from typing import Annotated, Any, Optional
from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class ServiceSettings(BaseSettings):
    """Base configuration shared across all Tailored microservices."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    service_name: str = "tailored-service"
    service_version: str = "0.1.0"
    environment: str = "development"
    log_level: str = "INFO"

    database_url: str = ""
    redis_url: str = "redis://redis:6379/0"
    redpanda_brokers: str = "redpanda:9092"

    otlp_endpoint: str = "http://otel-collector:4317"
    otel_enabled: bool = True

    jwks_url: str = "http://auth-service:8001/.well-known/jwks.json"
    jwt_issuer: str = "tailored-auth"
    jwt_audience: str = "tailored-api"
    internal_hmac_secret: str = "dev_internal_hmac_secret_change_in_prod"
    audit_actor_salt: str = "dev_audit_actor_salt_change_in_prod"

    cors_allow_origins: Annotated[list[str], NoDecode] = ["*"]
    default_feature_key: Optional[str] = None

    @field_validator("cors_allow_origins", mode="before")
    @classmethod
    def _parse_cors_origins(cls, value: Any) -> list[str]:
        if isinstance(value, str):
            raw = value.strip()
            if raw.startswith("["):
                import json
                parsed = json.loads(raw)
                return [str(x).strip() for x in parsed if str(x).strip()]
            return [part.strip() for part in raw.split(",") if part.strip()]
        if isinstance(value, (list, tuple)):
            return [str(x).strip() for x in value if str(x).strip()]
        return ["*"]

    @property
    def is_production(self) -> bool:
        return self.environment.strip().lower() in {"production", "prod"}

    def validate_production_settings(self) -> None:
        """Fail fast in production if dev secrets or wildcard CORS remain configured."""
        if not self.is_production:
            return
        for field_name, val in (
            ("internal_hmac_secret", self.internal_hmac_secret),
            ("audit_actor_salt", self.audit_actor_salt),
        ):
            if not val or val.startswith("dev_") or len(val) < 16:
                raise ValueError(
                    f"Production configuration error: {field_name} must be a non-dev secret >= 16 chars"
                )
        if not self.cors_allow_origins or "*" in self.cors_allow_origins:
            raise ValueError(
                "Production configuration error: cors_allow_origins must not contain '*'"
            )
