"""
Visitor funnel endpoint for the Store Intelligence API.

Computes a 4-stage conversion funnel from raw CV events and POS transactions:

    Stage 1 — Entries:      Distinct non-staff visitors with ENTRY / REENTRY events.
    Stage 2 — Zone visits:  Distinct non-staff visitors with ZONE_ENTER / ZONE_DWELL.
    Stage 3 — Billing:      Distinct non-staff visitors with BILLING_QUEUE_JOIN.
    Stage 4 — Purchases:    Correlated purchases via 5-minute time-window matching.

Route: GET /stores/{store_id}/funnel
"""

from __future__ import annotations

import logging
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event, PosTransaction
from app.schemas import FunnelResponse, FunnelStage

logger = logging.getLogger(__name__)

router = APIRouter(tags=["funnel"])

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

_CORRELATION_WINDOW = timedelta(minutes=5)
"""Maximum time gap between a BILLING_QUEUE_JOIN event and a POS transaction
for them to be considered correlated."""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _drop_off_pct(prev: int, curr: int) -> float:
    """Compute drop-off percentage between two funnel stages.

    Returns 0.0 when the previous stage count is zero (avoids division by zero).
    """
    if prev <= 0:
        return 0.0
    return round((prev - curr) / prev * 100, 2)


async def _count_distinct_visitors(
    db: AsyncSession,
    store_id: str,
    event_types: list[str],
) -> int:
    """Count distinct non-staff visitor IDs for the given event types in a store."""
    stmt = (
        select(func.count(func.distinct(Event.visitor_id)))
        .where(
            Event.store_id == store_id,
            Event.is_staff.is_(False),
            Event.event_type.in_(event_types),
        )
    )
    result = await db.execute(stmt)
    count: int | None = result.scalar()
    return count or 0


async def _correlated_purchases(db: AsyncSession, store_id: str) -> int:
    """Count distinct POS transactions that correlate with a billing event.

    For each POS transaction belonging to *store_id*, we check whether there
    is at least one event from a non-staff visitor
    whose timestamp falls within a 5-minute window before the transaction
    timestamp, matches zone_id like '%BILLING%', and event_type in
    ['BILLING_QUEUE_JOIN', 'ZONE_ENTER'].
    """
    from sqlalchemy import exists

    stmt = (
        select(func.count(func.distinct(PosTransaction.transaction_id)))
        .where(
            PosTransaction.store_id == store_id,
            exists()
            .where(
                Event.store_id == store_id,
                Event.event_type.in_(["BILLING_QUEUE_JOIN", "ZONE_ENTER"]),
                Event.zone_id.like("%BILLING%"),
                Event.is_staff == False,  # noqa: E712
                Event.timestamp >= PosTransaction.timestamp - _CORRELATION_WINDOW,
                Event.timestamp <= PosTransaction.timestamp,
            )
        )
    )

    result = await db.execute(stmt)
    count: int | None = result.scalar()
    return count or 0


# ---------------------------------------------------------------------------
# Route
# ---------------------------------------------------------------------------


@router.get(
    "/stores/{store_id}/funnel",
    response_model=FunnelResponse,
    summary="Get visitor conversion funnel",
    description=(
        "Returns a 4-stage funnel showing how distinct non-staff visitors "
        "progress from entry → zone engagement → billing queue → purchase."
    ),
)
async def get_funnel(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> FunnelResponse:
    """Build and return the visitor conversion funnel for *store_id*."""
    logger.info("Computing funnel for store_id=%s", store_id)

    # ------------------------------------------------------------------
    # Stage counts
    # ------------------------------------------------------------------
    stage_1_entries: int = await _count_distinct_visitors(
        db, store_id, ["ENTRY", "REENTRY"],
    )
    stage_2_zone_visits: int = await _count_distinct_visitors(
        db, store_id, ["ZONE_ENTER", "ZONE_DWELL"],
    )
    stage_3_billing: int = await _count_distinct_visitors(
        db, store_id, ["BILLING_QUEUE_JOIN"],
    )
    stage_4_purchases: int = await _correlated_purchases(db, store_id)

    # ------------------------------------------------------------------
    # Drop-off percentages
    # ------------------------------------------------------------------
    drop_1_to_2: float = _drop_off_pct(stage_1_entries, stage_2_zone_visits)
    drop_2_to_3: float = _drop_off_pct(stage_2_zone_visits, stage_3_billing)
    drop_3_to_4: float = _drop_off_pct(stage_3_billing, stage_4_purchases)

    # ------------------------------------------------------------------
    # Assemble response
    # ------------------------------------------------------------------
    stages: list[FunnelStage] = [
        FunnelStage(
            stage="stage_1",
            label="Entries",
            count=stage_1_entries,
            drop_off_pct=0.0,  # No prior stage to drop from
        ),
        FunnelStage(
            stage="stage_2",
            label="Zone Visits",
            count=stage_2_zone_visits,
            drop_off_pct=drop_1_to_2,
        ),
        FunnelStage(
            stage="stage_3",
            label="Billing Queue",
            count=stage_3_billing,
            drop_off_pct=drop_2_to_3,
        ),
        FunnelStage(
            stage="stage_4",
            label="Purchases",
            count=stage_4_purchases,
            drop_off_pct=drop_3_to_4,
        ),
    ]

    logger.info(
        "Funnel for %s: entries=%d, zones=%d, billing=%d, purchases=%d",
        store_id,
        stage_1_entries,
        stage_2_zone_visits,
        stage_3_billing,
        stage_4_purchases,
    )

    return FunnelResponse(
        store_id=store_id,
        stages=stages,
        total_entries=stage_1_entries,
        total_purchases=stage_4_purchases,
    )
