#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

HTTP_IP_MODE=false
if [[ "${1:-}" == "--http-ip" ]]; then
  HTTP_IP_MODE=true
fi

if [[ ! -f .env ]]; then
  echo "ERROR: .env not found. Run generate_prod_env.py first." >&2
  exit 1
fi

if ! grep -qE '^ENVIRONMENT=production$' .env; then
  echo "ERROR: .env must set ENVIRONMENT=production before deploying." >&2
  exit 1
fi

if grep -qE 'dev_internal_hmac_secret|tailored_dev_superpass|tailored_redis_dev_pass' .env; then
  echo "ERROR: .env still contains development placeholder secrets." >&2
  exit 1
fi

COMPOSE_FILES=(-f docker-compose.yml)
if [[ "$HTTP_IP_MODE" == "true" ]]; then
  COMPOSE_FILES+=(-f infra/compose/compose.ip-http.yml)
else
  # Sync Traefik cors-frontend origin list with API_DOMAIN from .env if present
  API_DOMAIN="$(grep -E '^API_DOMAIN=' .env | head -n1 | cut -d'=' -f2- | tr -d '[:space:]')"
  if [[ -n "${API_DOMAIN:-}" && -f infra/traefik/dynamic/routes.yml ]]; then
    python3 - "$API_DOMAIN" <<'PY'
import sys
from pathlib import Path

domain = sys.argv[1].removeprefix("https://").removeprefix("http://").strip("/")
p = Path("infra/traefik/dynamic/routes.yml")
text = p.read_text(encoding="utf-8")
old_block = '          - "https://tailored.app"\n          - "https://www.tailored.app"'
new_block = f'          - "https://{domain}"\n          - "https://www.{domain}"'
if old_block in text:
    p.write_text(text.replace(old_block, new_block, 1), encoding="utf-8")
PY
  fi
fi

docker compose "${COMPOSE_FILES[@]}" --profile infra --profile core --profile ai --profile workers up -d --build
docker compose "${COMPOSE_FILES[@]}" --profile infra --profile core --profile ai --profile workers ps
