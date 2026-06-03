"""
Anomaly detection endpoint for the Store Intelligence API.

Route: GET /stores/{store_id}/anomalies

Implements three anomaly detectors:
    1. BILLING_QUEUE_SPIKE — current queue depth vs 7-day moving average.
    2. CONVERSION_DROP — today's conversion rate vs 7-day average.
    3. DEAD_ZONE — zones with no visitor activity for >30 minutes.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, PosTransaction, CameraRegistry
from app.schemas import Anomaly, AnomalyResponse, Severity
from app.timezone_utils import to_local, to_utc

logger = logging.getLogger(__name__)

router = APIRouter(tags=["anomalies"])

# Path to the store layout file (zone definitions)
_STORE_LAYOUT_PATH: Path = Path(__file__).resolve().parent.parent / "data" / "store_layout.json"


def _now_utc() -> datetime:
    """Return timezone-aware UTC now."""
    return datetime.now(timezone.utc)


def _load_store_layout() -> dict[str, Any]:
    """
    Load zone definitions from ``data/store_layout.json``.
    """
    try:
        with open(_STORE_LAYOUT_PATH, "r", encoding="utf-8") as fh:
            data: dict[str, Any] = json.load(fh)
            logger.debug("Loaded store layout with %d keys", len(data))
            return data
    except FileNotFoundError:
        logger.warning("Store layout file not found at %s — skipping DEAD_ZONE check", _STORE_LAYOUT_PATH)
        return {}
    except (json.JSONDecodeError, OSError) as exc:
        logger.error("Failed to parse store layout file: %s", exc)
        return {}


async def _get_store_timezone_from_db(db: AsyncSession, store_id: str) -> str:
    """Look up the timezone configuration for a store."""
    stmt = select(CameraRegistry.timezone).where(CameraRegistry.store_id == store_id).limit(1)
    result = await db.execute(stmt)
    tz = result.scalar_one_or_none()
    return tz or "Asia/Kolkata"


# ---------------------------------------------------------------------------
# Individual Anomaly Detectors
# ---------------------------------------------------------------------------


async def _detect_billing_queue_spike(
    store_id: str,
    db: AsyncSession,
    now: datetime,
) -> list[Anomaly]:
    """
    BILLING_QUEUE_SPIKE — compare the latest queue_depth for the store
    against the 7-day average queue_depth.
    """
    anomalies: list[Anomaly] = []

    # --- Current depth: latest queue_depth from BILLING_QUEUE_JOIN events ---
    latest_stmt = (
        select(Event.queue_depth)
        .where(
            Event.store_id == store_id,
            Event.event_type == "BILLING_QUEUE_JOIN",
            Event.queue_depth.is_not(None),
        )
        .order_by(Event.timestamp.desc())
        .limit(1)
    )
    result = await db.execute(latest_stmt)
    row = result.scalar_one_or_none()

    if row is None:
        logger.debug("No BILLING_QUEUE_JOIN events found for store %s", store_id)
        return anomalies

    current_depth: int = int(row)

    # --- 7-day average depth ---
    seven_days_ago = now - timedelta(days=7)
    avg_stmt = (
        select(func.avg(Event.queue_depth))
        .where(
            Event.store_id == store_id,
            Event.event_type == "BILLING_QUEUE_JOIN",
            Event.queue_depth.is_not(None),
            Event.timestamp >= seven_days_ago,
        )
    )
    avg_result = await db.execute(avg_stmt)
    avg_depth_7d: float | None = avg_result.scalar_one_or_none()

    if avg_depth_7d is None or avg_depth_7d == 0:
        logger.debug(
            "Insufficient queue depth history for store %s — skipping BILLING_QUEUE_SPIKE",
            store_id,
        )
        return anomalies

    # --- Evaluate thresholds ---
    if current_depth > avg_depth_7d * 1.5:
        severity = Severity.CRITICAL if current_depth > avg_depth_7d * 2 else Severity.WARN
        anomalies.append(
            Anomaly(
                anomaly_type="BILLING_QUEUE_SPIKE",
                severity=severity,
                detail=(
                    f"Current queue depth ({current_depth}) exceeds "
                    f"7-day average ({avg_depth_7d:.1f}) by "
                    f"{current_depth / avg_depth_7d:.1f}×"
                ),
                suggested_action="Open additional billing counter immediately",
                detected_at=now,
                metadata={
                    "current_depth": current_depth,
                    "avg_depth_7d": round(avg_depth_7d, 2),
                    "ratio": round(current_depth / avg_depth_7d, 2),
                },
            )
        )

    return anomalies


async def _detect_conversion_drop(
    store_id: str,
    db: AsyncSession,
    now: datetime,
) -> list[Anomaly]:
    """
    CONVERSION_DROP — compare today's conversion rate (purchases / unique visitors)
    against the 7-day daily average conversion rate.
    """
    anomalies: list[Anomaly] = []
    
    # Retrieve local timezone for store
    store_tz = await _get_store_timezone_from_db(db, store_id)
    local_now = to_local(now, store_tz)
    local_today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    today_start = to_utc(local_today_start, store_tz)

    # --- Today's conversion rate ---
    today_visitors_stmt = (
        select(func.count(func.distinct(Event.visitor_id)))
        .where(
            Event.store_id == store_id,
            Event.event_type == "ENTRY",
            Event.is_staff.is_(False),
            Event.timestamp >= today_start,
            Event.timestamp <= now,
        )
    )
    today_visitors_result = await db.execute(today_visitors_stmt)
    today_visitors: int = today_visitors_result.scalar_one() or 0

    if today_visitors == 0:
        logger.debug("No visitors today for store %s — skipping CONVERSION_DROP", store_id)
        return anomalies

    today_purchases_stmt = (
        select(func.count(PosTransaction.transaction_id))
        .where(
            PosTransaction.store_id == store_id,
            PosTransaction.timestamp >= today_start,
            PosTransaction.timestamp <= now,
        )
    )
    today_purchases_result = await db.execute(today_purchases_stmt)
    today_purchases: int = today_purchases_result.scalar_one() or 0

    today_rate: float = today_purchases / today_visitors if today_visitors > 0 else 0.0

    # --- 7-day average conversion rate (computed per-day, then averaged) ---
    daily_rates: list[float] = []

    for day_offset in range(1, 8):
        day_start_local = local_today_start - timedelta(days=day_offset)
        day_end_local = day_start_local + timedelta(days=1)
        
        day_start = to_utc(day_start_local, store_tz)
        day_end = to_utc(day_end_local, store_tz)

        # Unique visitors for this day
        day_visitors_stmt = (
            select(func.count(func.distinct(Event.visitor_id)))
            .where(
                Event.store_id == store_id,
                Event.event_type == "ENTRY",
                Event.is_staff.is_(False),
                Event.timestamp >= day_start,
                Event.timestamp < day_end,
            )
        )
        day_visitors_result = await db.execute(day_visitors_stmt)
        day_visitors: int = day_visitors_result.scalar_one() or 0

        if day_visitors == 0:
            continue

        # Purchases for this day
        day_purchases_stmt = (
            select(func.count(PosTransaction.transaction_id))
            .where(
                PosTransaction.store_id == store_id,
                PosTransaction.timestamp >= day_start,
                PosTransaction.timestamp < day_end,
            )
        )
        day_purchases_result = await db.execute(day_purchases_stmt)
        day_purchases: int = day_purchases_result.scalar_one() or 0

        daily_rates.append(day_purchases / day_visitors)

    if not daily_rates:
        logger.debug(
            "Insufficient conversion history for store %s — skipping CONVERSION_DROP",
            store_id,
        )
        return anomalies

    avg_rate_7d: float = sum(daily_rates) / len(daily_rates)

    # --- Evaluate thresholds ---
    if avg_rate_7d > 0 and today_rate < avg_rate_7d * 0.8:
        severity = Severity.CRITICAL if today_rate < avg_rate_7d * 0.6 else Severity.WARN
        anomalies.append(
            Anomaly(
                anomaly_type="CONVERSION_DROP",
                severity=severity,
                detail=(
                    f"Today's conversion rate ({today_rate:.2%}) is below "
                    f"7-day average ({avg_rate_7d:.2%}) — "
                    f"{today_rate / avg_rate_7d:.1%} of baseline"
                ),
                suggested_action="Review billing zone staffing and queue wait times",
                detected_at=now,
                metadata={
                    "today_rate": round(today_rate, 4),
                    "avg_rate_7d": round(avg_rate_7d, 4),
                    "ratio": round(today_rate / avg_rate_7d, 4) if avg_rate_7d > 0 else 0.0,
                    "today_visitors": today_visitors,
                    "today_purchases": today_purchases,
                },
            )
        )

    return anomalies


async def _detect_dead_zones(
    store_id: str,
    db: AsyncSession,
    now: datetime,
) -> list[Anomaly]:
    """
    DEAD_ZONE — flag zones that have had no ZONE_ENTER event for >30 minutes.
    """
    anomalies: list[Anomaly] = []
    dead_zone_threshold = timedelta(minutes=30)

    store_layout = _load_store_layout()
    if not store_layout:
        return anomalies

    # Extract zone IDs from the layout
    zone_ids: list[str] = []
    if "zones" in store_layout:
        zones_data = store_layout["zones"]
        if isinstance(zones_data, list):
            for zone in zones_data:
                if isinstance(zone, dict) and "zone_id" in zone:
                    zone_ids.append(zone["zone_id"])
                elif isinstance(zone, str):
                    zone_ids.append(zone)
        elif isinstance(zones_data, dict):
            zone_ids.extend(zones_data.keys())
    else:
        zone_ids = list(store_layout.keys())

    if not zone_ids:
        logger.debug("No zones found in store layout — skipping DEAD_ZONE check")
        return anomalies

    for zone_id in zone_ids:
        # Find the most recent ZONE_ENTER event for this zone
        last_visit_stmt = (
            select(func.max(Event.timestamp))
            .where(
                Event.store_id == store_id,
                Event.zone_id == zone_id,
                Event.event_type == "ZONE_ENTER",
            )
        )
        last_visit_result = await db.execute(last_visit_stmt)
        last_visit: datetime | None = last_visit_result.scalar_one_or_none()
        if last_visit is not None and last_visit.tzinfo is None:
            last_visit = last_visit.replace(tzinfo=timezone.utc)

        if last_visit is None:
            # Zone has never been visited — flag it
            anomalies.append(
                Anomaly(
                    anomaly_type="DEAD_ZONE",
                    severity=Severity.INFO,
                    detail=f"Zone '{zone_id}' has no recorded visits",
                    suggested_action=f"Check camera feed for {zone_id} zone",
                    detected_at=now,
                    metadata={"zone_id": zone_id, "last_visit": None},
                )
            )
        elif (now - last_visit) > dead_zone_threshold:
            minutes_since = (now - last_visit).total_seconds() / 60
            anomalies.append(
                Anomaly(
                    anomaly_type="DEAD_ZONE",
                    severity=Severity.INFO,
                    detail=(
                        f"Zone '{zone_id}' has had no visitors for "
                        f"{minutes_since:.0f} minutes"
                    ),
                    suggested_action=f"Check camera feed for {zone_id} zone",
                    detected_at=now,
                    metadata={
                        "zone_id": zone_id,
                        "last_visit": last_visit.isoformat(),
                        "minutes_since_last_visit": round(minutes_since, 1),
                    },
                )
            )

    return anomalies


# ---------------------------------------------------------------------------
# Route
# ---------------------------------------------------------------------------


@router.get(
    "/stores/{store_id}/anomalies",
    response_model=AnomalyResponse,
    summary="Detect anomalies for a store",
    description="Runs all anomaly detectors and returns a consolidated list.",
)
async def get_anomalies(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> AnomalyResponse:
    """Run all anomaly detectors and return consolidated results."""
    now = _now_utc()
    logger.info("Running anomaly detection for store %s", store_id)

    all_anomalies: list[Anomaly] = []

    # 1. Billing queue spike
    try:
        queue_anomalies = await _detect_billing_queue_spike(store_id, db, now)
        all_anomalies.extend(queue_anomalies)
    except Exception:
        logger.exception("Error in BILLING_QUEUE_SPIKE detector for store %s", store_id)

    # 2. Conversion drop
    try:
        conversion_anomalies = await _detect_conversion_drop(store_id, db, now)
        all_anomalies.extend(conversion_anomalies)
    except Exception:
        logger.exception("Error in CONVERSION_DROP detector for store %s", store_id)

    # 3. Dead zones
    try:
        dead_zone_anomalies = await _detect_dead_zones(store_id, db, now)
        all_anomalies.extend(dead_zone_anomalies)
    except Exception:
        logger.exception("Error in DEAD_ZONE detector for store %s", store_id)

    logger.info(
        "Anomaly detection complete for store %s — %d anomalies found",
        store_id,
        len(all_anomalies),
    )

    return AnomalyResponse(
        store_id=store_id,
        anomalies=all_anomalies,
        checked_at=now,
    )
