"""
Store metrics endpoint – computes live KPIs from the events and POS tables.

Route (mounted under ``/api/v1`` by main.py):
    GET /stores/{store_id}/metrics

Metrics:
    unique_visitors      – distinct visitor count from ENTRY events.
    avg_dwell_per_zone   – average dwell_ms grouped by zone_id for ZONE_DWELL.
    queue_depth_current  – peak queue depth in the last 5 minutes.
    abandonment_rate     – BILLING_QUEUE_ABANDON / BILLING_QUEUE_JOIN.
    conversion_rate      – time-window-correlated purchases / unique_visitors.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, PosTransaction, PosLineItem
from app.schemas import (
    MetricsResponse,
    ZoneDwell,
    HeatmapResponse,
    HeatmapZone,
    TrafficResponse,
    TrafficPoint,
    ZoneFlowResponse,
    ZoneTransition,
    SkuCorrelationResponse,
    ZoneSkuCorrelation,
    VisitPatternsResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["metrics"])

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
_QUEUE_WINDOW_MINUTES: int = 5
_CONVERSION_WINDOW_MINUTES: int = 5
_LOW_CONFIDENCE_THRESHOLD: int = 20


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

async def _unique_visitors(
    session: AsyncSession,
    store_id: str,
) -> int:
    """COUNT(DISTINCT visitor_id) WHERE event_type='ENTRY' AND is_staff=False."""
    stmt = (
        select(func.count(func.distinct(Event.visitor_id)))
        .where(
            Event.store_id == store_id,
            Event.event_type == "ENTRY",
            Event.is_staff == False,  # noqa: E712 – SQLAlchemy requires ==
        )
    )
    result = await session.execute(stmt)
    return result.scalar_one() or 0


async def _avg_dwell_per_zone(
    session: AsyncSession,
    store_id: str,
) -> list[ZoneDwell]:
    """AVG(dwell_ms) GROUP BY zone_id WHERE event_type='ZONE_DWELL'."""
    stmt = (
        select(
            Event.zone_id,
            func.avg(Event.dwell_ms).label("avg_dwell_ms"),
        )
        .where(
            Event.store_id == store_id,
            Event.event_type == "ZONE_DWELL",
            Event.is_staff == False,  # noqa: E712
            Event.zone_id.isnot(None),
        )
        .group_by(Event.zone_id)
    )
    result = await session.execute(stmt)
    return [
        ZoneDwell(zone_id=row.zone_id, avg_dwell_ms=round(row.avg_dwell_ms, 2))
        for row in result.all()
    ]


async def _queue_depth_current(
    session: AsyncSession,
    store_id: str,
) -> int:
    """MAX(queue_depth) for BILLING_QUEUE_JOIN in the last 5 minutes."""
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=_QUEUE_WINDOW_MINUTES)
    stmt = (
        select(func.max(Event.queue_depth))
        .where(
            Event.store_id == store_id,
            Event.event_type == "BILLING_QUEUE_JOIN",
            Event.is_staff == False,  # noqa: E712
            Event.timestamp > cutoff,
        )
    )
    result = await session.execute(stmt)
    return result.scalar_one() or 0


async def _abandonment_rate(
    session: AsyncSession,
    store_id: str,
) -> float:
    """COUNT(BILLING_QUEUE_ABANDON) / COUNT(BILLING_QUEUE_JOIN)."""
    base_filter = [
        Event.store_id == store_id,
        Event.is_staff == False,  # noqa: E712
    ]

    join_stmt = (
        select(func.count())
        .where(
            *base_filter,
            Event.event_type == "BILLING_QUEUE_JOIN",
        )
    )
    abandon_stmt = (
        select(func.count())
        .where(
            *base_filter,
            Event.event_type == "BILLING_QUEUE_ABANDON",
        )
    )

    join_count = (await session.execute(join_stmt)).scalar_one() or 0
    abandon_count = (await session.execute(abandon_stmt)).scalar_one() or 0

    if join_count == 0:
        return 0.0
    return round(abandon_count / join_count, 4)


async def _conversion_rate(
    session: AsyncSession,
    store_id: str,
    unique_visitors: int,
) -> tuple[float, int]:
    """
    Time-Window Conversion Engine.

    For each POS transaction belonging to ``store_id``, look back 5 minutes
    to see if a matching billing-area event exists. Deduplicate by visitor_id
    to prevent double counting if multiple transactions occur for the same visitor.
    Return the conversion rate (%) and the raw correlated purchase count.
    """
    if unique_visitors == 0:
        return 0.0, 0

    # Fetch all POS transactions for this store
    pos_stmt = (
        select(PosTransaction)
        .where(PosTransaction.store_id == store_id)
    )
    pos_result = await session.execute(pos_stmt)
    transactions = pos_result.scalars().all()

    correlated_purchases: int = 0
    correlated_visitor_ids: set[str] = set()

    for txn in transactions:
        visitor_id = txn.correlated_visitor_id
        if not visitor_id:
            window_end = txn.timestamp
            window_start = window_end - timedelta(minutes=_CONVERSION_WINDOW_MINUTES)

            match_stmt = (
                select(Event.visitor_id)
                .where(
                    Event.store_id == store_id,
                    Event.event_type.in_(["BILLING_QUEUE_JOIN", "ZONE_ENTER"]),
                    Event.zone_id.like("%BILLING%"),
                    Event.is_staff == False,  # noqa: E712
                    Event.timestamp.between(window_start, window_end),
                )
                .order_by(Event.timestamp.desc())
            )
            result = await session.execute(match_stmt)
            candidates = result.scalars().all()
            for cand in candidates:
                if cand not in correlated_visitor_ids:
                    visitor_id = cand
                    break

        if visitor_id and visitor_id not in correlated_visitor_ids:
            correlated_visitor_ids.add(visitor_id)
            correlated_purchases += 1

    rate = round((correlated_purchases / unique_visitors) * 100, 2)
    return rate, correlated_purchases



# ---------------------------------------------------------------------------
# Route
# ---------------------------------------------------------------------------

@router.get(
    "/stores/{store_id}/metrics",
    response_model=MetricsResponse,
    summary="Store KPI metrics",
    description="Returns live KPI metrics for the specified store.",
)
async def get_store_metrics(
    store_id: str,
    session: AsyncSession = Depends(get_db),
) -> MetricsResponse:
    """Compute and return all store-level KPI metrics."""
    logger.info("Computing metrics for store_id=%s", store_id)

    try:
        visitors = await _unique_visitors(session, store_id)
        dwell_zones = await _avg_dwell_per_zone(session, store_id)
        queue_depth = await _queue_depth_current(session, store_id)
        abandon_rate = await _abandonment_rate(session, store_id)
        conv_rate, correlated = await _conversion_rate(session, store_id, visitors)
    except Exception:
        logger.exception("Failed to compute metrics for store_id=%s", store_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to compute store metrics.",
        )

    # Small sample gate
    data_confidence: str = "LOW" if visitors < _LOW_CONFIDENCE_THRESHOLD else "HIGH"

    return MetricsResponse(
        store_id=store_id,
        unique_visitors=visitors,
        avg_dwell_per_zone=dwell_zones,
        queue_depth_current=queue_depth,
        abandonment_rate=abandon_rate,
        conversion_rate=conv_rate,
        correlated_purchases=correlated,
        data_confidence=data_confidence,
    )


@router.get(
    "/stores/{store_id}/heatmap",
    response_model=HeatmapResponse,
    summary="Store zone heatmap",
    description="Returns normalized visit frequency and average dwell times per zone.",
)
async def get_store_heatmap(
    store_id: str,
    session: AsyncSession = Depends(get_db),
) -> HeatmapResponse:
    """Compute normalized visit frequency and dwell times per zone."""
    logger.info("Computing heatmap for store_id=%s", store_id)
    try:
        visitors = await _unique_visitors(session, store_id)
        
        # Query average dwell times per zone
        dwell_stmt = (
            select(
                Event.zone_id,
                func.avg(Event.dwell_ms).label("avg_dwell_ms"),
            )
            .where(
                Event.store_id == store_id,
                Event.event_type == "ZONE_DWELL",
                Event.is_staff == False,  # noqa: E712
                Event.zone_id.isnot(None),
            )
            .group_by(Event.zone_id)
        )
        dwell_result = await session.execute(dwell_stmt)
        dwell_data = {row.zone_id: float(row.avg_dwell_ms or 0.0) for row in dwell_result.all()}

        # Query visit counts (ZONE_ENTER events count)
        visit_stmt = (
            select(
                Event.zone_id,
                func.count(Event.event_id).label("visit_count"),
            )
            .where(
                Event.store_id == store_id,
                Event.event_type == "ZONE_ENTER",
                Event.is_staff == False,  # noqa: E712
                Event.zone_id.isnot(None),
            )
            .group_by(Event.zone_id)
        )
        visit_result = await session.execute(visit_stmt)
        visit_data = {row.zone_id: int(row.visit_count or 0) for row in visit_result.all()}

        all_zones = set(dwell_data.keys()).union(visit_data.keys())

        raw_heatmap = []
        for zone_id in all_zones:
            dwell = dwell_data.get(zone_id, 0.0)
            visits = visit_data.get(zone_id, 0)
            raw_heatmap.append({
                "zone_id": zone_id,
                "visit_count": visits,
                "avg_dwell": dwell,
            })

        max_visits = max([z["visit_count"] for z in raw_heatmap]) if raw_heatmap else 0
        max_dwell = max([z["avg_dwell"] for z in raw_heatmap]) if raw_heatmap else 0.0

        heatmap_zones = []
        for z in raw_heatmap:
            norm_visits = (z["visit_count"] / max_visits * 100.0) if max_visits > 0 else 0.0
            norm_dwell = (z["avg_dwell"] / max_dwell * 100.0) if max_dwell > 0.0 else 0.0
            heatmap_zones.append(
                HeatmapZone(
                    zone_id=z["zone_id"],
                    visit_frequency=round(norm_visits, 2),
                    avg_dwell=round(norm_dwell, 2),
                )
            )

        data_confidence = "LOW" if visitors < _LOW_CONFIDENCE_THRESHOLD else "HIGH"

        return HeatmapResponse(
            store_id=store_id,
            heatmap=heatmap_zones,
            data_confidence=data_confidence,
        )
    except Exception:
        logger.exception("Failed to compute heatmap for store_id=%s", store_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to compute store heatmap.",
        )


# -- Analytics Routes --------------------------------------------------------

@router.get(
    "/stores/{store_id}/traffic",
    response_model=TrafficResponse,
    summary="Get store traffic distribution",
)
async def get_store_traffic(
    store_id: str,
    granularity: str = "hour",  # "hour" or "day"
    db: AsyncSession = Depends(get_db),
) -> TrafficResponse:
    if granularity not in ("hour", "day"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Granularity must be 'hour' or 'day'",
        )

    # Fetch entries (excluding staff)
    stmt = (
        select(Event.timestamp)
        .where(
            Event.store_id == store_id,
            Event.event_type == "ENTRY",
            Event.is_staff == False,  # noqa: E712
        )
        .order_by(Event.timestamp.asc())
    )
    result = await db.execute(stmt)
    timestamps = result.scalars().all()

    # Group timestamps by hour or day
    distribution_dict: dict[datetime, int] = {}
    for ts in timestamps:
        # Normalize timezone to UTC
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        else:
            ts = ts.astimezone(timezone.utc)
            
        if granularity == "hour":
            key = ts.replace(minute=0, second=0, microsecond=0)
        else:
            key = ts.replace(hour=0, minute=0, second=0, microsecond=0)
            
        distribution_dict[key] = distribution_dict.get(key, 0) + 1

    traffic_distribution = [
        TrafficPoint(timestamp=ts, unique_visitors=count)
        for ts, count in sorted(distribution_dict.items())
    ]

    # Detect peak hour
    hour_counts: dict[int, int] = {}
    for ts in timestamps:
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        else:
            ts = ts.astimezone(timezone.utc)
        h = ts.hour
        hour_counts[h] = hour_counts.get(h, 0) + 1
        
    peak_hour = None
    if hour_counts:
        max_hour = max(hour_counts, key=hour_counts.get)
        peak_hour = f"{max_hour:02d}:00"

    return TrafficResponse(
        store_id=store_id,
        granularity=granularity,
        traffic_distribution=traffic_distribution,
        peak_hour=peak_hour,
    )


@router.get(
    "/stores/{store_id}/zone-flow",
    response_model=ZoneFlowResponse,
    summary="Get zone-to-zone transition flow matrix",
)
async def get_zone_flow(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> ZoneFlowResponse:
    # Query all events that represent visitor presence in zones or entry/exit
    stmt = (
        select(Event.visitor_id, Event.event_type, Event.zone_id, Event.timestamp)
        .where(
            Event.store_id == store_id,
            Event.is_staff == False,  # noqa: E712
            Event.event_type.in_(["ENTRY", "ZONE_ENTER", "BILLING_QUEUE_JOIN", "EXIT", "REENTRY"])
        )
        .order_by(Event.visitor_id, Event.timestamp.asc())
    )
    result = await db.execute(stmt)
    rows = result.all()

    # Group by visitor
    visitor_journeys: dict[str, list[str]] = {}
    for row in rows:
        vid = row.visitor_id
        loc = None
        if row.event_type in ("ENTRY", "REENTRY"):
            loc = "ENTRY"
        elif row.event_type == "EXIT":
            loc = "EXIT"
        elif row.event_type == "BILLING_QUEUE_JOIN":
            loc = "BILLING"
        elif row.event_type == "ZONE_ENTER":
            loc = row.zone_id or "UNKNOWN"

        if loc:
            if vid not in visitor_journeys:
                visitor_journeys[vid] = []
            if not visitor_journeys[vid] or visitor_journeys[vid][-1] != loc:
                visitor_journeys[vid].append(loc)

    # Count transitions
    transition_counts: dict[tuple[str, str], int] = {}
    source_counts: dict[str, int] = {}

    for journey in visitor_journeys.values():
        for i in range(len(journey) - 1):
            src = journey[i]
            dst = journey[i+1]
            pair = (src, dst)
            transition_counts[pair] = transition_counts.get(pair, 0) + 1
            source_counts[src] = source_counts.get(src, 0) + 1

    transitions = []
    for (src, dst), count in transition_counts.items():
        total_src = source_counts.get(src, 1)
        prob = count / total_src
        transitions.append(
            ZoneTransition(
                from_zone=src,
                to_zone=dst,
                count=count,
                probability=round(prob, 4),
            )
        )

    transitions.sort(key=lambda t: (t.from_zone, -t.count))

    return ZoneFlowResponse(
        store_id=store_id,
        transitions=transitions,
    )


@router.get(
    "/stores/{store_id}/sku-correlation",
    response_model=SkuCorrelationResponse,
    summary="Get zone dwell vs purchase value correlation",
)
async def get_sku_correlation(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> SkuCorrelationResponse:
    # 1. Fetch all correlated transactions
    stmt = (
        select(PosTransaction)
        .where(
            PosTransaction.store_id == store_id,
            PosTransaction.correlated_visitor_id.isnot(None),
        )
    )
    res = await db.execute(stmt)
    transactions = res.scalars().all()

    # Map visitor_id -> list of transactions
    visitor_txns: dict[str, list[PosTransaction]] = {}
    for txn in transactions:
        vid = txn.correlated_visitor_id
        if vid:
            if vid not in visitor_txns:
                visitor_txns[vid] = []
            visitor_txns[vid].append(txn)

    # 2. Fetch dwell events for these visitors
    vids = list(visitor_txns.keys())
    zone_dwells: dict[str, list[float]] = {}  # zone_id -> list of dwell times
    zone_values: dict[str, list[float]] = {}  # zone_id -> list of basket values

    if vids:
        dwell_stmt = (
            select(Event.visitor_id, Event.zone_id, Event.dwell_ms)
            .where(
                Event.store_id == store_id,
                Event.visitor_id.in_(vids),
                Event.event_type == "ZONE_DWELL",
                Event.is_staff == False,  # noqa: E712
                Event.zone_id.isnot(None),
            )
        )
        dwell_res = await db.execute(dwell_stmt)
        dwell_rows = dwell_res.all()

        visitor_zone_dwell: dict[tuple[str, str], float] = {}
        for row in dwell_rows:
            key = (row.visitor_id, row.zone_id)
            visitor_zone_dwell[key] = visitor_zone_dwell.get(key, 0.0) + float(row.dwell_ms)

        for (vid, zone_id), dwell_ms in visitor_zone_dwell.items():
            txns = visitor_txns.get(vid, [])
            for txn in txns:
                if zone_id not in zone_dwells:
                    zone_dwells[zone_id] = []
                    zone_values[zone_id] = []
                zone_dwells[zone_id].append(dwell_ms)
                zone_values[zone_id].append(txn.basket_value_inr)

    correlations = []
    for zone_id in zone_dwells:
        dwell_list = zone_dwells[zone_id]
        val_list = zone_values[zone_id]
        avg_dwell = sum(dwell_list) / len(dwell_list) if dwell_list else 0.0
        avg_val = sum(val_list) / len(val_list) if val_list else 0.0
        correlations.append(
            ZoneSkuCorrelation(
                zone_id=zone_id,
                avg_dwell_ms=round(avg_dwell, 2),
                avg_basket_value_inr=round(avg_val, 2),
            )
        )

    correlations.sort(key=lambda c: c.zone_id)

    return SkuCorrelationResponse(
        store_id=store_id,
        correlations=correlations,
    )


@router.get(
    "/stores/{store_id}/visit-patterns",
    response_model=VisitPatternsResponse,
    summary="Get visitor repeat ratio and session duration statistics",
)
async def get_visit_patterns(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> VisitPatternsResponse:
    # 1. Unique visitors (ENTRY count per visitor)
    stmt = (
        select(Event.visitor_id, func.count(Event.event_id).label("entry_count"))
        .where(
            Event.store_id == store_id,
            Event.event_type == "ENTRY",
            Event.is_staff == False,  # noqa: E712
        )
        .group_by(Event.visitor_id)
    )
    res = await db.execute(stmt)
    rows = res.all()

    unique_visitors = len(rows)
    repeat_visitors = sum(1 for row in rows if row.entry_count > 1)

    # Repeat ratio
    ratio = (repeat_visitors / unique_visitors) if unique_visitors > 0 else 0.0

    # 2. Avg session duration
    time_stmt = (
        select(
            Event.visitor_id,
            func.min(Event.timestamp).label("first_ts"),
            func.max(Event.timestamp).label("last_ts"),
        )
        .where(
            Event.store_id == store_id,
            Event.is_staff == False,  # noqa: E712
        )
        .group_by(Event.visitor_id)
    )
    time_res = await db.execute(time_stmt)
    time_rows = time_res.all()

    durations = []
    for row in time_rows:
        first = row.first_ts
        last = row.last_ts
        if first and last:
            if first.tzinfo is None:
                first = first.replace(tzinfo=timezone.utc)
            if last.tzinfo is None:
                last = last.replace(tzinfo=timezone.utc)
            diff_min = (last - first).total_seconds() / 60.0
            durations.append(diff_min)

    avg_duration = sum(durations) / len(durations) if durations else 0.0

    return VisitPatternsResponse(
        store_id=store_id,
        unique_visitors=unique_visitors,
        repeat_visitors_count=repeat_visitors,
        repeat_visitor_ratio=round(ratio, 4),
        avg_session_duration_minutes=round(avg_duration, 2),
    )

