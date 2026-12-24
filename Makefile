# FSS LMS dev commands. Works in Git Bash on Windows (GNU make) and on Linux CI.
# Env: the root .env is loaded if present (see the .env.example section in
# docs/handoffs/0b-api-skeleton.md); otherwise variables come from the shell/CI.
# Only the API's own variables are exported, and only to the API targets (security S4):
# pnpm/Next.js/Playwright recipes never see the DB passwords or JWT_SECRET from .env.

-include .env

API_TARGETS := migrate seed openapi test-api lint-api fee-check
$(API_TARGETS): export DATABASE_URL := $(DATABASE_URL)
$(API_TARGETS): export MIGRATION_DATABASE_URL := $(MIGRATION_DATABASE_URL)
$(API_TARGETS): export JWT_SECRET := $(JWT_SECRET)
$(API_TARGETS): export APP_ENV := $(APP_ENV)
$(API_TARGETS): export PLATFORM_DATABASE_URL := $(PLATFORM_DATABASE_URL)
$(API_TARGETS): export PLATFORM_JWT_SECRET := $(PLATFORM_JWT_SECRET)

COMPOSE := docker compose -f infra/docker-compose.yml $(if $(wildcard .env),--env-file .env)
API := cd apps/api && uv run

.PHONY: dev down migrate seed fee-check openapi gen-client test test-api test-web lint lint-api lint-web e2e

dev: ## Start postgres, pgbouncer, redis and the api (http://127.0.0.1:8000/health)
	$(COMPOSE) up -d --build --wait

down: ## Stop the stack (keeps the database volume)
	$(COMPOSE) down

migrate: ## Alembic upgrade head as the owner role (MIGRATION_DATABASE_URL)
	$(API) alembic upgrade head

seed: ## Dev-only demo schools (al-noor.localhost, city-grammar.localhost) as the owner role
	$(API) python -m scripts.seed_dev

fee-check: ## Run the fee integrity check now for every school with fees on
	$(API) python -m scripts.fee_check --all

openapi: ## Export the API schema to packages/api-client/openapi.json (no DB needed)
	$(API) python -m app.openapi_export ../../packages/api-client/openapi.json
	$(API) python -m app.openapi_export --platform ../../packages/api-client/openapi-platform.json

gen-client: openapi ## Export the API schema and regenerate the TS client (packages/api-client/src/schema.d.ts)
	pnpm --filter @fss/api-client generate

test: test-api test-web

test-api: ## Needs a database: `make dev && make migrate` first (or CI's service container)
	$(API) pytest -q

test-web:
	pnpm --filter web test

lint: lint-api lint-web

lint-api:
	$(API) ruff check .
	$(API) ruff format --check .
	$(API) mypy

lint-web:
	pnpm --filter web lint
	pnpm --filter web typecheck
	pnpm --filter @fss/api-client check

e2e:
	pnpm --filter web e2e
