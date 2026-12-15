"""CostForge FastAPI application entrypoint."""

from __future__ import annotations

import json
import logging
import time
import uuid

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.orm import Session

from .api.v1 import advisor, audit, auth, company, costing, dashboards, imports, masters, pilot
from .config import get_settings
from .database import get_db

logger = logging.getLogger("costforge")
logging.basicConfig(level=logging.INFO, format="%(message)s")

settings = get_settings()

app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="Manufacturing Costing & Profitability Intelligence API (Decimal-safe, PostgreSQL 16).",
    openapi_url="/openapi.json",
    docs_url="/docs",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    request_id = request.headers.get("X-Request-Id", str(uuid.uuid4()))
    request.state.request_id = request_id
    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = round((time.perf_counter() - started) * 1000, 2)
    response.headers["X-Request-Id"] = request_id
    logger.info(
        json.dumps(
            {
                "event": "http_request",
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            }
        )
    )
    return response


@app.get(f"{settings.api_v1_prefix}/health", tags=["ops"])
def health() -> dict[str, str]:
    """Liveness probe."""
    return {"status": "ok"}


@app.get(f"{settings.api_v1_prefix}/ready", tags=["ops"])
def ready(db: Session = Depends(get_db)) -> dict[str, str]:
    """Readiness probe verifying PostgreSQL connectivity."""
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        ) from exc
    return {"status": "ready"}


app.include_router(auth.router, prefix=settings.api_v1_prefix)
app.include_router(audit.router, prefix=settings.api_v1_prefix)
app.include_router(masters.router, prefix=settings.api_v1_prefix)
app.include_router(company.router, prefix=settings.api_v1_prefix)
app.include_router(imports.router, prefix=settings.api_v1_prefix)
app.include_router(costing.router, prefix=settings.api_v1_prefix)
app.include_router(dashboards.router, prefix=settings.api_v1_prefix)
app.include_router(advisor.router, prefix=settings.api_v1_prefix)
app.include_router(pilot.router, prefix=settings.api_v1_prefix)
