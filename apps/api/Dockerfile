# Local dev image. The source is bind-mounted by infra/docker-compose.yml; only deps are baked in.
FROM python:3.12-slim-bookworm

COPY --from=ghcr.io/astral-sh/uv:0.12.19 /uv /bin/uv

# Keep the venv outside /app so the bind mount (and a host .venv) never hides it.
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Pango for PDF challans (WeasyPrint install docs, Debian with wheels). No system fonts needed:
# the Urdu and Latin fonts are bundled in app/modules/fees/fonts.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz0b libharfbuzz-subset0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY pyproject.toml uv.lock .python-version ./
# bytecode compiled here: the PDF worker processes would otherwise compile it at every start
RUN uv sync --frozen --no-dev --no-cache --compile-bytecode

COPY . .

RUN useradd --create-home --uid 10001 app
USER app

EXPOSE 8000
CMD ["/opt/venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
