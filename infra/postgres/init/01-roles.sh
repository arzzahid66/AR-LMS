#!/bin/sh
# Creates the database and the two roles (docs/DB-ARCHITECTURE.md, RULES R1.4):
#   fss_owner: owns the database/schema, runs Alembic migrations.
#   fss_app:   FastAPI runtime. Not owner, not superuser, no BYPASSRLS, no CREATEDB/CREATEROLE.
#   fss_platform: the separate Super Admin service (RULES R9). Not owner, not superuser; it has
#              BYPASSRLS (it works across schools), but only the table grants migrations give it.
# Table grants for fss_app are given per table in migrations (nothing by default).
#
# Runs once on an empty data dir via /docker-entrypoint-initdb.d (local Docker),
# and from CI against the Postgres service container (PGHOST/PGUSER/PGPASSWORD set).
# Passwords come from the environment and are passed as psql variables (quoted by psql).
set -eu

: "${FSS_OWNER_PASSWORD:?FSS_OWNER_PASSWORD is required}"
: "${FSS_APP_PASSWORD:?FSS_APP_PASSWORD is required}"
: "${FSS_PLATFORM_PASSWORD:?FSS_PLATFORM_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --dbname postgres \
  -v owner_pw="$FSS_OWNER_PASSWORD" -v app_pw="$FSS_APP_PASSWORD" \
  -v platform_pw="$FSS_PLATFORM_PASSWORD" <<'SQL'
CREATE ROLE fss_owner LOGIN PASSWORD :'owner_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE fss_app LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
CREATE ROLE fss_platform LOGIN PASSWORD :'platform_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS NOINHERIT;

CREATE DATABASE fss OWNER fss_owner;
REVOKE ALL ON DATABASE fss FROM PUBLIC;
GRANT CONNECT ON DATABASE fss TO fss_app;
GRANT CONNECT ON DATABASE fss TO fss_platform;

\connect fss
ALTER SCHEMA public OWNER TO fss_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fss_app;
GRANT USAGE ON SCHEMA public TO fss_platform;
SQL
