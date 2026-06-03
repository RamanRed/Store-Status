"""
Structured log drain — writes important events to the system_logs table.

This is NOT a replacement for Python's logging module. It writes
BUSINESS-SIGNIFICANT events (pipeline start/stop, weapon alerts,
ingestion errors, camera pause/resume) to PostgreSQL for queryability.
"""

from datetime import datetime, timezone
import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import SystemLog

logger = logging.getLogger(__name__)


async def log_event(
    db: AsyncSession,
    *,
    level: str,
    service: str,
    component: str,
    message: str,
    store_id: str | None = None,
    camera_id: str | None = None,
    trace_id: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    """
    Write a structured log record to the system_logs table.

    Fails silently — never crash the calling code due to log write failure.
    """
    try:
        record = SystemLog(
            logged_at=datetime.now(timezone.utc),
            level=level.upper(),
            service=service,
            component=component,
            store_id=store_id,
            camera_id=camera_id,
            trace_id=trace_id,
            message=message,
            log_metadata=metadata,
        )
        db.add(record)
        await db.flush()
    except Exception:
        logger.exception("Failed to write structured log to DB — ignoring")
