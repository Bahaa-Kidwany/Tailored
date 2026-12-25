FROM python:3.12-slim

WORKDIR /app

RUN pip install --no-cache-dir alembic "psycopg[binary]" sqlalchemy

COPY . /app

CMD ["python", "run_migrations.py"]
