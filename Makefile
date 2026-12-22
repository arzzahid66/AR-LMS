# FSS LMS dev commands. Works in Git Bash on Windows (GNU make) and on Linux CI.
# Env: the root .env is loaded if present (see the .env.example section in
# docs/handoffs/0b-api-skeleton.md); otherwise variables come from the shell/CI.

-include .env
export

COMPOSE := docker compose -f infra/docker-compose.yml $(if $(wildcard .env),--env-file .env)
API := cd apps/api && uv run

.PHONY: dev down migrate seed test test-api test-web lint lint-api lint-web e2e

dev: ## Start postgres, pgbouncer, redis and the api (http://127.0.0.1:8000/health)
	$(COMPOSE) up -d --build --wait

down: ## Stop the stack (keeps the database volume)
	$(COMPOSE) down

migrate: ## Alembic upgrade head as the owner role (MIGRATION_DATABASE_URL)
	$(API) alembic upgrade head

seed: ## Dev-only demo schools (al-noor.localhost, city-grammar.localhost) as the owner role
	$(API) python scripts/seed_dev.py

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

e2e:
	pnpm --filter web e2e
