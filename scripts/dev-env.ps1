# Local, non-secret settings for the Docker Postgres and the mock stock API. Use: . .\scripts\dev-env.ps1
$env:DATABASE_URL = "postgres://quote_app@127.0.0.1:5433/ridgeline"
$env:DATABASE_ADMIN_URL = "postgres://ridgeline@127.0.0.1:5433/ridgeline"
$env:STOCK_API_URL = "http://127.0.0.1:8090"
$env:RULES_PATH = "config/approval_rules.json"
$env:NOW = "2026-10-12T09:30:00-05:00"
