# Local, non-secret settings for the Docker Postgres and the mock stock API. Use: source scripts/dev-env.sh
export DATABASE_URL=postgres://quote_app@127.0.0.1:5433/ridgeline
export DATABASE_ADMIN_URL=postgres://ridgeline@127.0.0.1:5433/ridgeline
export STOCK_API_URL=http://127.0.0.1:8090
export RULES_PATH=config/approval_rules.json
export NOW=2026-10-12T09:30:00-05:00
