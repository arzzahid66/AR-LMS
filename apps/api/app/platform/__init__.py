"""Super Admin platform service (RULES R9): a separate ASGI app (`app.platform_main:app`).

It runs as its own process with its own DB role (fss_platform), JWT secret and audience, and
is never mounted by the school API or reachable through a school's host.
"""
