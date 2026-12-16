import asyncio
import logging
import time
from typing import Any, Awaitable, Callable, Iterable, Optional

from aiokafka import AIOKafkaConsumer
from opentelemetry import trace

from tailored_kit.messaging_redpanda.envelope import EventEnvelope, extract_trace_context
from tailored_kit.messaging_redpanda.producer import RedpandaProducer

logger = logging.getLogger(__name__)
tracer = trace.get_tracer(__name__)

EventHandler = Callable[[EventEnvelope], Awaitable[None]]


class RedpandaConsumer:
    """Resilient Redpanda consumer extracting W3C trace contexts with retry backoff and DLQ routing."""

    def __init__(
        self,
        *,
        brokers: str,
        topics: Iterable[str],
        group_id: str,
        handler: EventHandler,
        dlq_producer: Optional[RedpandaProducer] = None,
        max_retries: int = 3,
        commit_batch_size: int = 1,
        commit_interval_s: float = 2.0,
    ) -> None:
        self.brokers = brokers
        self.topics = list(topics)
        self.group_id = group_id
        self.handler = handler
        self.dlq_producer = dlq_producer
        self.max_retries = max_retries
        self.commit_batch_size = max(1, commit_batch_size)
        self.commit_interval_s = max(0.1, commit_interval_s)
        self._consumer: Optional[AIOKafkaConsumer] = None
        self._task: Optional[asyncio.Task] = None
        self._stopping = False
        self.is_healthy: bool = True

    def _create_consumer(self) -> AIOKafkaConsumer:
        return AIOKafkaConsumer(
            *self.topics,
            bootstrap_servers=self.brokers,
            group_id=self.group_id,
            enable_auto_commit=False,
            auto_offset_reset="earliest",
        )

    async def start(self) -> None:
        self._stopping = False
        self.is_healthy = True
        self._consumer = self._create_consumer()
        await self._consumer.start()
        self._task = asyncio.create_task(self._run_loop(), name=f"rp-consumer-{self.group_id}")
        logger.info("RedpandaConsumer started for topics=%s group=%s", self.topics, self.group_id)

    async def stop(self) -> None:
        self._stopping = True
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        if self._consumer:
            await self._consumer.stop()
            self._consumer = None

    async def _process_message(self, msg: Any) -> None:
        parent_ctx = extract_trace_context(msg.headers)
        raw = msg.value.decode("utf-8", errors="replace") if isinstance(msg.value, (bytes, bytearray)) else str(msg.value)
        try:
            envelope = EventEnvelope.model_validate_json(raw)
        except Exception as exc:
            logger.error("Invalid EventEnvelope on %s: %s", msg.topic, exc)
            if self.dlq_producer and self.dlq_producer.is_ready:
                dlq_env = EventEnvelope(
                    event_type="consumer.invalid_envelope",
                    producer_service=self.group_id,
                    aggregate_type="raw_message",
                    aggregate_id=str(getattr(msg, "offset", "unknown")),
                    payload={"source_topic": msg.topic, "error": str(exc), "raw_preview": raw[:2000]},
                )
                await self._send_to_dlq(msg.topic, dlq_env)
            return

        with tracer.start_as_current_span(
            f"redpanda.consume:{envelope.event_type}",
            context=parent_ctx,
        ) as span:
            span.set_attribute("messaging.system", "kafka")
            span.set_attribute("messaging.destination.name", msg.topic)
            if envelope.feature_key:
                span.set_attribute("tailored.feature_key", envelope.feature_key)

            ok = await self._execute_with_retries(envelope)
            if not ok and self.dlq_producer and self.dlq_producer.is_ready:
                await self._send_to_dlq(msg.topic, envelope)

    async def _run_loop(self) -> None:
        backoff_s = 1.0
        while not self._stopping:
            if self._consumer is None:
                try:
                    self._consumer = self._create_consumer()
                    await self._consumer.start()
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    self.is_healthy = False
                    logger.warning("RedpandaConsumer reconnect failed (%s); retrying in %.1fs", exc, backoff_s)
                    await asyncio.sleep(backoff_s)
                    backoff_s = min(backoff_s * 2, 30.0)
                    continue

            self.is_healthy = True
            backoff_s = 1.0
            uncommitted = 0
            last_commit = time.monotonic()
            try:
                async for msg in self._consumer:
                    if self._stopping:
                        break
                    await self._process_message(msg)
                    uncommitted += 1
                    if uncommitted >= self.commit_batch_size or (time.monotonic() - last_commit) >= self.commit_interval_s:
                        await self._consumer.commit()
                        uncommitted = 0
                        last_commit = time.monotonic()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.is_healthy = False
                logger.exception("RedpandaConsumer loop error (%s); restarting consumer", exc)
            finally:
                if uncommitted > 0 and self._consumer is not None:
                    try:
                        await self._consumer.commit()
                    except Exception as exc:
                        logger.warning("Failed final offset commit on %s: %s", self.group_id, exc)
                if not self._stopping and self._consumer is not None:
                    try:
                        await self._consumer.stop()
                    except Exception:
                        pass
                    self._consumer = None

            if not self._stopping:
                await asyncio.sleep(backoff_s)
                backoff_s = min(backoff_s * 2, 30.0)

    async def _execute_with_retries(self, envelope: EventEnvelope) -> bool:
        for attempt in range(1, self.max_retries + 1):
            try:
                await self.handler(envelope)
                return True
            except Exception as exc:
                logger.warning(
                    "Handler failed for event_id=%s attempt=%s/%s: %s",
                    envelope.event_id,
                    attempt,
                    self.max_retries,
                    exc,
                )
                if attempt < self.max_retries:
                    await asyncio.sleep(min(2 ** (attempt - 1), 8))
        return False

    async def _send_to_dlq(self, source_topic: str, envelope: EventEnvelope) -> None:
        assert self.dlq_producer is not None
        dlq_topic = f"{source_topic}.dlq"
        try:
            await self.dlq_producer.publish(dlq_topic, envelope)
            logger.error("Routed event_id=%s to DLQ %s", envelope.event_id, dlq_topic)
        except Exception as exc:
            logger.exception("Failed publishing event_id=%s to DLQ %s: %s", envelope.event_id, dlq_topic, exc)
