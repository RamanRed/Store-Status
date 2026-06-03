"""
Health-check endpoint for the Store Intelligence API.

Reports per-store camera feed freshness and a global event count.
A store's feed is considered ``STALE_FEED`` when the most recent event is
older than 10 minutes.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, SystemLog
from app.schemas import FeedStatus, HealthResponse, StoreHealth, SystemLogOut

logger = logging.getLogger(__name__)

router = APIRouter()

_STALE_THRESHOLD_MINUTES: float = 10.0


def _now_utc() -> datetime:
    """Return timezone-aware UTC now."""
    return datetime.now(timezone.utc)


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="System & feed health",
    description=(
        "Returns the health status of every store's camera feed and the "
        "total number of ingested events."
    ),
)
async def health_check(
    db: AsyncSession = Depends(get_db),
) -> HealthResponse:
    """
    Evaluate feed freshness per store and return overall system health.

    For each distinct ``store_id`` the endpoint computes:
    * **last_event_timestamp** – ``MAX(timestamp)`` for that store.
    * **lag_minutes** – minutes between *now* and the last event.
    * **feed_status** – ``STALE_FEED`` when lag exceeds 10 min, else ``OK``.
    """
    now = _now_utc()

    # ------------------------------------------------------------------
    # 1. Per-store: latest event timestamp
    # ------------------------------------------------------------------
    store_query = (
        select(
            Event.store_id,
            func.max(Event.timestamp).label("last_event_ts"),
        )
        .group_by(Event.store_id)
    )
    store_result = await db.execute(store_query)
    store_rows = store_result.all()

    stores: list[StoreHealth] = []
    for row in store_rows:
        store_id: str = row.store_id
        last_event_ts: datetime | None = row.last_event_ts

        if last_event_ts is not None:
            # Ensure we compare tz-aware datetimes
            if last_event_ts.tzinfo is None:
                last_event_ts = last_event_ts.replace(tzinfo=timezone.utc)
            lag_minutes = (now - last_event_ts).total_seconds() / 60.0
        else:
            lag_minutes = float("inf")

        feed_status = (
            FeedStatus.STALE_FEED
            if lag_minutes > _STALE_THRESHOLD_MINUTES
            else FeedStatus.OK
        )

        stores.append(
            StoreHealth(
                store_id=store_id,
                last_event_timestamp=last_event_ts,
                lag_minutes=round(lag_minutes, 2),
                feed_status=feed_status,
            )
        )

    # ------------------------------------------------------------------
    # 2. Global total event count
    # ------------------------------------------------------------------
    count_query = select(func.count(Event.event_id))
    count_result = await db.execute(count_query)
    total_events: int = count_result.scalar_one()

    logger.info(
        "Health check completed — %d store(s), %d total events",
        len(stores),
        total_events,
    )

    return HealthResponse(
        status="ok",
        stores=stores,
        total_events=total_events,
        checked_at=now,
    )


@router.get(
    "/logs",
    response_model=list[SystemLogOut],
    summary="Query system logs",
    description="Returns recent system_logs rows as JSON. Allows operators to query logs without SSH access.",
)
async def query_logs(
    store_id: str | None = None,
    level: str | None = None,
    since: datetime | None = None,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
) -> list[SystemLogOut]:
    """
    Query the system_logs table with optional filters for store_id, level, and logged_at timestamp.
    """
    query = select(SystemLog).order_by(SystemLog.logged_at.desc())
    if store_id:
        query = query.where(SystemLog.store_id == store_id)
    if level:
        query = query.where(SystemLog.level == level.upper())
    if since:
        if since.tzinfo is None:
            since = since.replace(tzinfo=timezone.utc)
        query = query.where(SystemLog.logged_at >= since)
    
    # Cap limit to prevent DOS
    limit = min(max(limit, 1), 1000)
    query = query.limit(limit)
    
    result = await db.execute(query)
    logs = result.scalars().all()
    return list(logs)

