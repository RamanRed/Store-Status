"""
FastAPI entrypoint for the Purplle Store Intelligence API.

Wires together all route modules, middleware, startup/shutdown lifecycle,
and structured request logging.
"""

from __future__ import annotations

import asyncio
import csv
import logging
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import AsyncGenerator

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.database import AsyncSessionLocal, create_tables, dispose_engine
from app.models import PosTransaction

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(name)s | %(levelname)s | %(message)s",
)
logger = logging.getLogger("app")

# ---------------------------------------------------------------------------
# Data paths
# ---------------------------------------------------------------------------

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
POS_CSV_PATH = DATA_DIR / "pos_transactions.csv"


# ---------------------------------------------------------------------------
# Lifespan (startup / shutdown)
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Application lifespan: create tables and load POS data on startup."""
    # ── Startup ──────────────────────────────────────────────────────────
    logger.info("Creating database tables …")
    await create_tables()

    # Load POS transactions from CSV (if file exists)
    await _load_pos_transactions()

    # Seed default cameras if registry is empty
    await _seed_default_cameras()

    logger.info("✅ Application startup complete")
    yield

    # ── Shutdown ─────────────────────────────────────────────────────────
    logger.info("Shutting down — disposing DB engine and Redis …")
    await dispose_engine()
    try:
        from app.database import close_redis
        await close_redis()
    except Exception:
        logger.exception("Failed to close Redis connection during shutdown")
    logger.info("✅ Application shutdown complete")


async def _seed_default_cameras() -> None:
    """Seed default cameras for STORE_BLR_002 if camera_registry is empty."""
    from sqlalchemy import select
    from app.models import CameraRegistry
    from app.cameras import sync_pipeline_config
    from datetime import datetime

    async with AsyncSessionLocal() as session:
        try:
            stmt = select(CameraRegistry).limit(1)
            res = await session.execute(stmt)
            if res.scalar_one_or_none() is not None:
                logger.info("Camera registry is not empty — skipping default seeding")
                return

            logger.info("Camera registry is empty — seeding default cameras for STORE_BLR_002...")
            clip_start = datetime.fromisoformat("2026-03-03T14:00:00+05:30")

            cams = [
                CameraRegistry(
                    camera_id="CAM_ENTRY_01",
                    store_id="STORE_BLR_002",
                    camera_type="entry",
                    label="Main Entrance",
                    video_source="data/CAM_1.mp4",
                    timezone="Asia/Kolkata",
                    clip_start_time=clip_start,
                    is_active=True,
                    is_paused=False,
                ),
                CameraRegistry(
                    camera_id="CAM_FLOOR_01",
                    store_id="STORE_BLR_002",
                    camera_type="floor",
                    label="Main Floor",
                    video_source="data/CAM_2.mp4",
                    timezone="Asia/Kolkata",
                    clip_start_time=clip_start,
                    is_active=True,
                    is_paused=False,
                ),
                CameraRegistry(
                    camera_id="CAM_FLOOR_02",
                    store_id="STORE_BLR_002",
                    camera_type="floor",
                    label="Floor Section B",
                    video_source="data/CAM_3.mp4",
                    timezone="Asia/Kolkata",
                    clip_start_time=clip_start,
                    is_active=True,
                    is_paused=False,
                ),
                CameraRegistry(
                    camera_id="CAM_BILLING_01",
                    store_id="STORE_BLR_002",
                    camera_type="billing",
                    label="Billing Counter",
                    video_source="data/CAM_4.mp4",
                    timezone="Asia/Kolkata",
                    clip_start_time=clip_start,
                    is_active=True,
                    is_paused=False,
                ),
                CameraRegistry(
                    camera_id="CAM_ENTRY_02",
                    store_id="STORE_BLR_002",
                    camera_type="entry",
                    label="Side Entrance",
                    video_source="data/CAM_5.mp4",
                    timezone="Asia/Kolkata",
                    clip_start_time=clip_start,
                    is_active=True,
                    is_paused=False,
                ),
            ]

            session.add_all(cams)
            await session.commit()
            
            # Sync to pipeline_config.yaml
            await sync_pipeline_config(session)
            logger.info("✅ Default cameras seeded and synced to pipeline_config.yaml")
        except Exception:
            logger.exception("Failed to seed default cameras")
            await session.rollback()


async def _load_pos_transactions() -> None:
    """Load POS transactions from CSV into the database (idempotent)."""
    if not POS_CSV_PATH.exists():
        logger.info("POS CSV not found at %s — skipping", POS_CSV_PATH)
        return

    loaded = 0
    skipped = 0

    async with AsyncSessionLocal() as session:
        try:
            with open(POS_CSV_PATH, newline="", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    txn_id = row.get("transaction_id", "").strip()
                    if not txn_id:
                        skipped += 1
                        continue

                    # Parse timestamp — handle multiple formats
                    ts_raw = row.get("timestamp", "").strip()
                    try:
                        ts = datetime.fromisoformat(ts_raw)
                    except ValueError:
                        try:
                            ts = datetime.strptime(ts_raw, "%Y-%m-%d %H:%M:%S")
                        except ValueError:
                            logger.warning("Unparseable POS timestamp: %s", ts_raw)
                            skipped += 1
                            continue

                    visitor_id = row.get("correlated_visitor_id")
                    if visitor_id:
                        visitor_id = visitor_id.strip() or None

                    sku_ids = None
                    if "sku_ids" in row and row["sku_ids"]:
                        val = row["sku_ids"].strip()
                        if val.startswith("[") and val.endswith("]"):
                            try:
                                import json
                                sku_ids = json.loads(val)
                            except Exception:
                                sku_ids = [s.strip() for s in val[1:-1].split(",") if s.strip()]
                        else:
                            sku_ids = [s.strip() for s in val.split(",") if s.strip()]

                    item_count = None
                    if "item_count" in row and row["item_count"]:
                        try:
                            item_count = int(row["item_count"])
                        except ValueError:
                            pass
                    elif sku_ids is not None:
                        item_count = len(sku_ids)

                    txn = PosTransaction(
                        transaction_id=txn_id,
                        store_id=row.get("store_id", "").strip(),
                        timestamp=ts,
                        basket_value_inr=float(row.get("basket_value_inr", 0)),
                        correlated_visitor_id=visitor_id,
                        sku_ids=sku_ids,
                        item_count=item_count,
                    )
                    session.add(txn)

                    if sku_ids:
                        from app.models import PosLineItem
                        avg_price = txn.basket_value_inr / len(sku_ids) if len(sku_ids) > 0 else 0.0
                        for sku in sku_ids:
                            line_item = PosLineItem(
                                transaction_id=txn_id,
                                store_id=txn.store_id,
                                sku_id=sku,
                                category="General",
                                quantity=1,
                                unit_price_inr=avg_price,
                            )
                            session.add(line_item)

                    if visitor_id:
                        from datetime import timedelta
                        from sqlalchemy import delete
                        from app.models import Event
                        delete_stmt = (
                            delete(Event)
                            .where(
                                Event.store_id == txn.store_id,
                                Event.visitor_id == visitor_id,
                                Event.event_type == "BILLING_QUEUE_ABANDON",
                                Event.timestamp >= ts - timedelta(minutes=5),
                                Event.timestamp <= ts,
                            )
                        )
                        await session.execute(delete_stmt)

                    try:
                        await session.flush()
                        loaded += 1
                    except Exception:
                        await session.rollback()
                        skipped += 1  # duplicate or error

            await session.commit()
            logger.info(
                "POS transactions loaded: %d inserted, %d skipped", loaded, skipped
            )
        except Exception:
            logger.exception("Failed to load POS transactions")
            await session.rollback()


# ---------------------------------------------------------------------------
# FastAPI App
# ---------------------------------------------------------------------------

app = FastAPI(
    title="Purplle Store Intelligence API",
    description=(
        "Unified Store Operations & Security OS — "
        "Real-time visitor analytics, funnel analysis, anomaly detection, "
        "and weapon alert system."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

# ---------------------------------------------------------------------------
# Middleware
# ---------------------------------------------------------------------------

# CORS — allow all origins for development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next) -> Response:
    """
    Log every request with trace_id, endpoint, latency_ms, status_code.
    Also attaches trace_id header to response.
    """
    trace_id = str(uuid.uuid4())
    request.state.trace_id = trace_id

    start = time.perf_counter()
    response: Response = await call_next(request)
    latency_ms = round((time.perf_counter() - start) * 1000, 2)

    # Extract store_id from path if present
    store_id = ""
    path_parts = request.url.path.strip("/").split("/")
    if "stores" in path_parts:
        idx = path_parts.index("stores")
        if idx + 1 < len(path_parts):
            store_id = path_parts[idx + 1]

    logger.info(
        "trace_id=%s endpoint=%s method=%s store_id=%s "
        "status=%d latency_ms=%.2f",
        trace_id,
        request.url.path,
        request.method,
        store_id,
        response.status_code,
        latency_ms,
    )

    # Log to system_logs for store-specific endpoints or under /api/v1
    if store_id or request.url.path.startswith("/api/v1"):
        endpoint_name = "unknown"
        if len(path_parts) >= 2 and path_parts[0] == "api" and path_parts[1] == "v1":
            if len(path_parts) >= 3:
                if path_parts[2] == "stores" and len(path_parts) >= 5:
                    endpoint_name = path_parts[4]
                else:
                    endpoint_name = path_parts[2]
        else:
            endpoint_name = path_parts[-1] if path_parts else "root"

        try:
            from app.log_drain import log_event

            async def _log_to_db():
                async with AsyncSessionLocal() as db:
                    await log_event(
                        db=db,
                        level="INFO",
                        service="api",
                        component=endpoint_name,
                        store_id=store_id or None,
                        trace_id=trace_id,
                        message=f"{request.method} {request.url.path} → {response.status_code} in {latency_ms}ms",
                        metadata={"latency_ms": latency_ms, "status_code": response.status_code},
                    )
                    await db.commit()

            # Timeout guard — don't let a DB/Redis hang block the response
            await asyncio.wait_for(_log_to_db(), timeout=2.0)
        except asyncio.TimeoutError:
            logger.warning("Request logging timed out for %s", request.url.path)
        except Exception:
            logger.exception("Failed to write request log to DB in middleware")

    response.headers["X-Trace-ID"] = trace_id
    response.headers["X-Latency-Ms"] = str(latency_ms)
    return response


# ---------------------------------------------------------------------------
# Global Exception Handler
# ---------------------------------------------------------------------------

@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Catch unhandled exceptions — return 503 with structured JSON, no stack traces."""
    trace_id = getattr(request.state, "trace_id", str(uuid.uuid4()))
    logger.exception(
        "Unhandled exception: trace_id=%s endpoint=%s",
        trace_id,
        request.url.path,
    )
    return JSONResponse(
        status_code=503,
        content={
            "error": "Service temporarily unavailable",
            "trace_id": trace_id,
            "detail": "An internal error occurred. Please retry.",
        },
    )


# ---------------------------------------------------------------------------
# Include Routers (all under /api/v1/ prefix)
# ---------------------------------------------------------------------------

from app.ingestion import router as ingestion_router  # noqa: E402
from app.metrics import router as metrics_router  # noqa: E402
from app.funnel import router as funnel_router  # noqa: E402
from app.anomalies import router as anomalies_router  # noqa: E402
from app.health import router as health_router  # noqa: E402
from app.cameras import router as cameras_router  # noqa: E402
from app.pos_ingest import router as pos_router  # noqa: E402
from app.alerts import router as alerts_router  # noqa: E402
from app.predict import router as predict_router  # noqa: E402
from app.statistics import router as statistics_router  # noqa: E402
from app.event_validation import router as event_validation_router  # noqa: E402

app.include_router(ingestion_router, prefix="/api/v1", tags=["ingestion"])
app.include_router(metrics_router, prefix="/api/v1", tags=["metrics"])
app.include_router(funnel_router, prefix="/api/v1", tags=["funnel"])
app.include_router(anomalies_router, prefix="/api/v1", tags=["anomalies"])
app.include_router(health_router, prefix="/api/v1", tags=["health"])
app.include_router(cameras_router, prefix="/api/v1", tags=["cameras"])
app.include_router(pos_router, prefix="/api/v1", tags=["pos"])
app.include_router(alerts_router, prefix="/api/v1", tags=["alerts"])
app.include_router(predict_router, prefix="/api/v1", tags=["predict"])
app.include_router(statistics_router, prefix="/api/v1", tags=["statistics"])
app.include_router(event_validation_router, prefix="/api/v1", tags=["event-logs"])


# ---------------------------------------------------------------------------
# Root redirect & lightweight ping
# ---------------------------------------------------------------------------

@app.get("/", include_in_schema=False)
async def root() -> dict[str, str]:
    """Redirect root to API docs."""
    return {
        "service": "Purplle Store Intelligence API",
        "version": "1.0.0",
        "docs": "/docs",
        "health": "/api/v1/health",
    }


@app.get("/ping", include_in_schema=False)
async def ping() -> dict[str, str]:
    """Lightweight health check — no DB, no Redis. Useful for Docker health probes."""
    return {"status": "ok"}
