#!/usr/bin/env python3
"""Generate a production .env file from .env.example with strong random secrets."""

from __future__ import annotations

import argparse
import secrets
from pathlib import Path
from typing import Dict


def _random_secret(nbytes: int = 24) -> str:
    return secrets.token_urlsafe(nbytes)


def generate_prod_env(
    *,
    domain: str,
    acme_email: str,
    template_path: Path,
    output_path: Path,
    force: bool = False,
) -> Path:
    if output_path.exists() and not force:
        raise FileExistsError(f"{output_path} already exists; pass --force to overwrite.")

    clean_domain = domain.strip().lower().removeprefix("https://").removeprefix("http://").strip("/")
    if not clean_domain or "." not in clean_domain:
        raise ValueError(f"Invalid domain: {domain!r}")
    if "@" not in acme_email:
        raise ValueError(f"Invalid ACME email: {acme_email!r}")

    redis_password = _random_secret(24)
    replacements: Dict[str, str] = {
        "ENVIRONMENT": "production",
        "API_DOMAIN": clean_domain,
        "ACME_EMAIL": acme_email.strip(),
        "CORS_ALLOW_ORIGINS": f"https://{clean_domain},https://www.{clean_domain}",
        "VITE_API_BASE_URL": "/api/v1",
        "POSTGRES_SUPERPASS": _random_secret(24),
        "AUTH_DB_PASSWORD": _random_secret(20),
        "PRIVACY_VAULT_DB_PASSWORD": _random_secret(20),
        "PROFILE_DB_PASSWORD": _random_secret(20),
        "JOBS_DB_PASSWORD": _random_secret(20),
        "DOCUMENTS_DB_PASSWORD": _random_secret(20),
        "PIPELINE_DB_PASSWORD": _random_secret(20),
        "BILLING_DB_PASSWORD": _random_secret(20),
        "AI_AGENT_DB_PASSWORD": _random_secret(20),
        "NOTIFICATIONS_DB_PASSWORD": _random_secret(20),
        "LANGFUSE_DB_PASSWORD": _random_secret(20),
        "REDIS_PASSWORD": redis_password,
        "REDIS_URL": f"redis://:{redis_password}@redis:6379/0",
        "CLICKHOUSE_PASSWORD": _random_secret(24),
        "MINIO_ROOT_PASSWORD": _random_secret(24),
        "INTERNAL_HMAC_SECRET": _random_secret(32),
        "AUDIT_ACTOR_SALT": _random_secret(32),
        "EMAIL_ENCRYPTION_KEY": _random_secret(32),
        "GRAFANA_ADMIN_PASSWORD": _random_secret(20),
        "LANGFUSE_NEXTAUTH_SECRET": _random_secret(32),
        "LANGFUSE_SALT": _random_secret(24),
        "LANGFUSE_ENCRYPTION_KEY": secrets.token_hex(32),
        "LANGFUSE_HOST": f"https://{clean_domain}",
    }

    lines = template_path.read_text(encoding="utf-8").splitlines()
    out_lines: list[str] = []
    seen: set[str] = set()
    for line in lines:
        stripped = line.strip()
        if stripped and not stripped.startswith("#") and "=" in line:
            key = line.split("=", 1)[0].strip()
            if key in replacements:
                out_lines.append(f"{key}={replacements[key]}")
                seen.add(key)
                continue
        out_lines.append(line)

    for key, val in replacements.items():
        if key not in seen:
            out_lines.append(f"{key}={val}")

    output_path.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate production .env for single-VPS deployment.")
    parser.add_argument("--domain", required=True, help="Primary domain name, e.g. app.example.com")
    parser.add_argument("--acme-email", required=True, help="Email for Let's Encrypt TLS certificates")
    parser.add_argument("--template", default=".env.example", help="Template .env file path")
    parser.add_argument("--output", default=".env", help="Output .env file path")
    parser.add_argument("--force", action="store_true", help="Overwrite existing output file")
    args = parser.parse_args()

    out = generate_prod_env(
        domain=args.domain,
        acme_email=args.acme_email,
        template_path=Path(args.template),
        output_path=Path(args.output),
        force=args.force,
    )
    print(f"Generated production env at {out}")


if __name__ == "__main__":
    main()
