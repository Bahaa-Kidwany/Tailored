from pathlib import Path
import yaml

from tailored_kit.config import ServiceSettings

ROOT = Path(__file__).resolve().parents[2]


def _load_yaml(rel_path: str) -> dict:
    return yaml.safe_load((ROOT / rel_path).read_text(encoding="utf-8"))


def test_compose_ports_bound_to_localhost_except_traefik():
    compose_files = [
        "infra/compose/compose.infra.yml",
        "infra/compose/compose.core.yml",
        "infra/compose/compose.ai.yml",
        "infra/compose/compose.workers.yml",
        "infra/compose/compose.observability.yml",
    ]
    for cf in compose_files:
        data = _load_yaml(cf)
        for svc_name, svc in data["services"].items():
            # Every service must have mem_limit
            assert "mem_limit" in svc, f"{cf}:{svc_name} missing mem_limit"
            # No :latest image tags
            img = svc.get("image", "")
            assert not img.endswith(":latest"), f"{cf}:{svc_name} uses :latest tag ({img})"
            # Healthcheck required on all long-running services
            if svc.get("restart") != "no":
                assert "healthcheck" in svc, f"{cf}:{svc_name} missing healthcheck"
            for port_spec in svc.get("ports", []):
                p = str(port_spec)
                if svc_name == "traefik-gateway" and p in {"80:80", "443:443"}:
                    continue
                assert p.startswith("127.0.0.1:"), f"{cf}:{svc_name} exposes public port {p}"


def test_redis_langfuse_and_redpanda_hardened():
    infra = _load_yaml("infra/compose/compose.infra.yml")
    redis = infra["services"]["redis"]
    cmd_str = " ".join(redis["command"])
    assert "--requirepass" in cmd_str

    redpanda = infra["services"]["redpanda"]
    rp_cmd = " ".join(redpanda["command"])
    assert "--mode dev-container" not in rp_cmd

    assert "db-migrate" in infra["services"]
    assert infra["services"]["db-migrate"]["restart"] == "no"

    obs = _load_yaml("infra/compose/compose.observability.yml")
    assert obs["services"]["langfuse"]["environment"]["AUTH_DISABLE_SIGNUP"] == "true"


def test_traefik_tls_cors_and_router_hardening():
    traefik = _load_yaml("infra/traefik/traefik.yml")
    assert traefik["api"]["insecure"] is False
    assert traefik["api"]["dashboard"] is False
    assert "websecure" in traefik["entryPoints"]
    assert traefik["entryPoints"]["web"]["http"]["redirections"]["entryPoint"]["to"] == "websecure"
    assert "letsencrypt" in traefik["certificatesResolvers"]

    routes = _load_yaml("infra/traefik/dynamic/routes.yml")
    middlewares = routes["http"]["middlewares"]
    assert "cors-frontend" in middlewares
    assert "rate-limit-default" in middlewares

    routers = routes["http"]["routers"]
    assert "phase0-probe" not in routers
    assert "auth-forward" in routers["profile-public-parse"]["middlewares"]
    for r_name, r_cfg in routers.items():
        assert r_cfg["entryPoints"] == ["websecure"], f"Router {r_name} not on websecure"
        assert r_cfg.get("tls", {}).get("certResolver") == "letsencrypt", f"Router {r_name} missing TLS"


def test_env_example_covers_production_settings_and_no_alembic_dev_pass():
    env_text = (ROOT / ".env.example").read_text(encoding="utf-8")
    env_keys = {
        line.split("=", 1)[0].strip()
        for line in env_text.splitlines()
        if line.strip() and not line.strip().startswith("#") and "=" in line
    }
    required_keys = {
        "ENVIRONMENT",
        "CORS_ALLOW_ORIGINS",
        "REDIS_PASSWORD",
        "INTERNAL_HMAC_SECRET",
        "AUDIT_ACTOR_SALT",
        "ACME_EMAIL",
        "GEMINI_API_KEY",
        "STRIPE_WEBHOOK_SECRET",
        "PAYMOB_HMAC_SECRET",
        "EMAIL_ENCRYPTION_KEY",
    }
    assert required_keys.issubset(env_keys)
    assert "TAILORED_DATA_DIR" not in env_keys

    # Interconnected check with Step 1 ServiceSettings
    s = ServiceSettings(
        environment="production",
        internal_hmac_secret="prod_hmac_secret_123456",
        audit_actor_salt="prod_salt_value_123456",
        cors_allow_origins="https://tailored.app",
    )
    s.validate_production_settings()

    alembic_text = (ROOT / "infra/migrations/alembic.ini").read_text(encoding="utf-8")
    assert "tailored_dev_superpass" not in alembic_text


def test_single_vps_frontend_container_and_traefik_spa_route():
    core = _load_yaml("infra/compose/compose.core.yml")
    fe = core["services"]["frontend"]
    assert "mem_limit" in fe
    assert "healthcheck" in fe
    assert "ports" not in fe
    assert "internal_mesh" in fe["networks"]

    dockerfile = (ROOT / "frontend/Dockerfile").read_text(encoding="utf-8")
    assert ":latest" not in dockerfile
    assert "EXPOSE 8080" in dockerfile
    assert "VITE_API_BASE_URL" in dockerfile

    nginx_conf = (ROOT / "frontend/nginx.conf").read_text(encoding="utf-8")
    assert "try_files $uri $uri/ /index.html;" in nginx_conf
    assert "location = /healthz" in nginx_conf

    routes = _load_yaml("infra/traefik/dynamic/routes.yml")
    fe_router = routes["http"]["routers"]["frontend-spa"]
    assert fe_router["priority"] == 1
    assert fe_router["entryPoints"] == ["websecure"]
    assert fe_router["tls"]["certResolver"] == "letsencrypt"
    assert routes["http"]["services"]["frontend-svc"]["loadBalancer"]["servers"][0]["url"] == "http://frontend:8080"


def test_generate_prod_env_produces_valid_production_secrets(tmp_path):
    import importlib.util

    spec = importlib.util.spec_from_file_location("generate_prod_env", ROOT / "infra/scripts/generate_prod_env.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)

    out_file = tmp_path / ".env"
    mod.generate_prod_env(
        domain="tailored.example.com",
        acme_email="ops@tailored.example.com",
        template_path=ROOT / ".env.example",
        output_path=out_file,
    )
    text = out_file.read_text(encoding="utf-8")
    assert "dev_internal_hmac_secret" not in text
    assert "tailored_dev_superpass" not in text
    assert "tailored_redis_dev_pass" not in text

    kv = {
        line.split("=", 1)[0].strip(): line.split("=", 1)[1].strip()
        for line in text.splitlines()
        if line.strip() and not line.strip().startswith("#") and "=" in line
    }
    assert kv["ENVIRONMENT"] == "production"
    assert kv["REDIS_PASSWORD"] in kv["REDIS_URL"]
    assert kv["CORS_ALLOW_ORIGINS"] == "https://tailored.example.com,https://www.tailored.example.com"

    # Interconnected check with ServiceSettings.validate_production_settings()
    s = ServiceSettings(
        environment=kv["ENVIRONMENT"],
        internal_hmac_secret=kv["INTERNAL_HMAC_SECRET"],
        audit_actor_salt=kv["AUDIT_ACTOR_SALT"],
        cors_allow_origins=kv["CORS_ALLOW_ORIGINS"],
    )
    s.validate_production_settings()

    ip_out = tmp_path / ".env.ip"
    mod.generate_prod_env(
        ip="169.58.140.251",
        template_path=ROOT / ".env.example",
        output_path=ip_out,
    )
    ip_kv = {
        line.split("=", 1)[0].strip(): line.split("=", 1)[1].strip()
        for line in ip_out.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#") and "=" in line
    }
    assert ip_kv["ENVIRONMENT"] == "production"
    assert ip_kv["CORS_ALLOW_ORIGINS"] == "http://169.58.140.251"
    ServiceSettings(
        environment=ip_kv["ENVIRONMENT"],
        internal_hmac_secret=ip_kv["INTERNAL_HMAC_SECRET"],
        audit_actor_salt=ip_kv["AUDIT_ACTOR_SALT"],
        cors_allow_origins=ip_kv["CORS_ALLOW_ORIGINS"],
    ).validate_production_settings()


def test_http_ip_override_config():
    traefik_ip = _load_yaml("infra/traefik/traefik.ip-http.yml")
    assert traefik_ip["api"]["insecure"] is False
    assert traefik_ip["entryPoints"]["web"]["address"] == ":80"

    routes_ip = _load_yaml("infra/traefik/dynamic-ip/routes.yml")
    routers_ip = routes_ip["http"]["routers"]
    assert "phase0-probe" not in routers_ip
    assert "auth-forward" in routers_ip["profile-public-parse"]["middlewares"]
    assert routers_ip["frontend-spa"]["priority"] == 1
    assert routers_ip["frontend-spa"]["entryPoints"] == ["web"]
