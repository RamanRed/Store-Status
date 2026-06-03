"""
POS transaction ingestion router for the Store Intelligence API.

Route: POST /pos/transactions

Accepts a batch of up to 100 POS transactions, performs idempotent insertions
via UNIQUE-constraint check using nested savepoints, runs 5-minute lookback
correlation to assign visitor IDs, and logs to system_logs.
"""

from __future__ import annotations

import logging
import time
import uuid
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import PosTransaction, Event, PosLineItem
from app.schemas import PosTransactionIn, PosIngestResponse
from app.log_drain import log_event

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/pos", tags=["pos"])

MAX_POS_BATCH_SIZE = 100
CORRELATION_WINDOW = timedelta(minutes=5)


@router.post(
    "/transactions",
    response_model=PosIngestResponse,
    status_code=status.HTTP_200_OK,
    summary="Ingest a batch of POS transactions",
    description=(
        "Accepts a JSON array of up to 100 POS transactions. Duplicates (by transaction_id) "
        "are skipped. For each transaction, a 5-minute lookback is executed to correlate "
        "and associate a visitor ID."
    ),
)
async def ingest_pos_transactions(
    transactions: list[PosTransactionIn] = Body(...),
    db: AsyncSession = Depends(get_db),
) -> PosIngestResponse:
    """Ingest POS transactions and run correlation matching."""
    trace_id = str(uuid.uuid4())
    start_ns = time.perf_counter_ns()

    accepted = 0
    duplicates_skipped = 0
    log_store_id = None

    if len(transactions) > MAX_POS_BATCH_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Batch size {len(transactions)} exceeds maximum of {MAX_POS_BATCH_SIZE}.",
        )

    for txn_in in transactions:
        if not log_store_id:
            log_store_id = txn_in.store_id

        sku_ids = None
        item_count = None
        if txn_in.line_items:
            sku_ids = [item.sku_id for item in txn_in.line_items]
            item_count = sum(item.quantity for item in txn_in.line_items)
        else:
            sku_ids = txn_in.sku_ids
            item_count = txn_in.item_count

        txn = PosTransaction(
            transaction_id=txn_in.transaction_id,
            store_id=txn_in.store_id,
            timestamp=txn_in.timestamp,
            basket_value_inr=txn_in.basket_value_inr,
            correlated_visitor_id=None,
            sku_ids=sku_ids,
            item_count=item_count,
        )

        try:
            async with db.begin_nested():
                # Perform 5-minute correlation lookback check
                match_stmt = (
                    select(Event.visitor_id)
                    .where(
                        Event.store_id == txn.store_id,
                        Event.event_type.in_(["BILLING_QUEUE_JOIN", "ZONE_ENTER"]),
                        Event.zone_id.like("%BILLING%"),
                        Event.is_staff == False,  # noqa: E712
                        Event.timestamp >= txn.timestamp - CORRELATION_WINDOW,
                        Event.timestamp <= txn.timestamp,
                    )
                    .order_by(Event.timestamp.desc())
                    .limit(1)
                )
                match_result = await db.execute(match_stmt)
                visitor_id = match_result.scalar_one_or_none()
                if visitor_id:
                    txn.correlated_visitor_id = visitor_id
                    
                    # Delete any corresponding BILLING_QUEUE_ABANDON event within the 5-minute window
                    from sqlalchemy import delete
                    delete_stmt = (
                        delete(Event)
                        .where(
                            Event.store_id == txn.store_id,
                            Event.visitor_id == visitor_id,
                            Event.event_type == "BILLING_QUEUE_ABANDON",
                            Event.timestamp >= txn.timestamp - CORRELATION_WINDOW,
                            Event.timestamp <= txn.timestamp,
                        )
                    )
                    await db.execute(delete_stmt)

                db.add(txn)
                if txn_in.line_items:
                    for item_in in txn_in.line_items:
                        line_item = PosLineItem(
                            transaction_id=txn.transaction_id,
                            store_id=txn.store_id,
                            sku_id=item_in.sku_id,
                            category=item_in.category,
                            quantity=item_in.quantity,
                            unit_price_inr=item_in.unit_price_inr,
                        )
                        db.add(line_item)
                await db.flush()
            accepted += 1
        except IntegrityError:
            duplicates_skipped += 1
            logger.debug("Duplicate POS transaction ID: %s", txn_in.transaction_id)
            continue
        except Exception:
            logger.exception("Failed to insert POS transaction: %s", txn_in.transaction_id)
            continue

    try:
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Failed to commit POS ingestion batch | trace_id=%s", trace_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database commit failed.",
        )

    latency_ms = (time.perf_counter_ns() - start_ns) / 1_000_000

    # Log to system_logs
    await log_event(
        db,
        level="INFO",
        service="api",
        component="pos_ingest",
        store_id=log_store_id,
        trace_id=trace_id,
        message=f"Ingested {accepted} POS transactions ({duplicates_skipped} skipped) in {latency_ms:.2f}ms",
        metadata={
            "accepted": accepted,
            "duplicates_skipped": duplicates_skipped,
            "latency_ms": latency_ms,
        },
    )

    return PosIngestResponse(
        accepted=accepted,
        duplicates_skipped=duplicates_skipped,
        trace_id=trace_id,
    )
