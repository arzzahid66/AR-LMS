# Modules

One folder per feature module (router, schemas, service, models, permissions). Each package
exposes `module = Module(key, router)` and is listed in `REGISTRY` (`__init__.py`). The
registry mounts the router at `/api/v1/<key>` behind `require_module(<key>)`, so a module that
is off for a school returns 403. Modules import only `app.core`, never each other.
