from fastapi import FastAPI

from app import health

app = FastAPI(title="FSS LMS API", version="0.0.0")
app.include_router(health.router)
