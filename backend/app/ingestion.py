"""
Event ingestion endpoint for the Store Intelligence API.

Route: POST /events/ingest (mounted under /api/v1 by main.py)

Accepts a batch of up to 500 events, performs idempotent upserts via
UNIQUE-constraint-based deduplication, and returns a structured response
that never raises 5xx for duplicate or validation errors.
"""

from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, status
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event
from app.schemas import EventIn, IngestResponse, ValidationError

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

MAX_BATCH_SIZE: int = 500

# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------

router = APIRouter(tags=["ingestion"])


def _event_in_to_orm(event: EventIn) -> Event:
    """Convert a validated Pydantic EventIn to an SQLAlchemy Event ORM instance."""
    return Event(
        event_id=event.event_id,
        store_id=event.store_id,
        camera_id=event.camera_id,
        visitor_id=event.visitor_id,
        event_type=event.event_type.value,
        timestamp=event.timestamp,
        zone_id=event.zone_id,
        dwell_ms=event.dwell_ms,
        is_staff=event.is_staff,
        confidence=event.confidence,
        queue_depth=event.queue_depth,
        sku_zone=event.sku_zone,
        session_seq=event.session_seq,
    )


@router.post(
    "/events/ingest",
    response_model=IngestResponse,
    status_code=status.HTTP_200_OK,
    summary="Ingest a batch of visitor events",
    description=(
        "Accepts a JSON array of up to 500 events. Duplicates (by event_id) "
        "are silently skipped. Validation errors are collected and returned "
        "in the response body — the endpoint never returns 5xx for bad input "
        "or duplicates."
    ),
)
async def ingest_events(
    events: list[dict[str, Any]] = Body(
        ...,
        openapi_examples={
            "single_event": {
                "summary": "Single event",
                "value": [
                    {
                        "event_id": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
                        "store_id": "STORE-001",
                        "camera_id": "CAM-01",
                        "visitor_id": "VIS-12345",
                        "event_type": "ENTRY",
                        "timestamp": "2026-05-31T12:00:00Z",
                        "confidence": 0.95,
                        "session_seq": 0,
                    }
                ],
            }
        },
    ),
    db: AsyncSession = Depends(get_db),
) -> IngestResponse:
    """
    Ingest a batch of events into the events table.

    Guarantees:
        - Idempotent: duplicate ``event_id`` values are counted but never
          cause an error response.
        - Partial success: valid events are persisted even when some entries
          in the batch fail validation.
        - Never 5xx for duplicates or validation issues.
    """
    trace_id: str = str(uuid.uuid4())
    start_ns: int = time.perf_counter_ns()

    accepted: int = 0
    duplicates_skipped: int = 0
    validation_errors: list[ValidationError] = []

    # Enforce batch-size ceiling explicitly (defense-in-depth)
    if len(events) > MAX_BATCH_SIZE:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Batch size {len(events)} exceeds maximum of {MAX_BATCH_SIZE}. "
                "Split into smaller batches."
            ),
        )

    # Derive store_id for logging from the first parseable event, if any
    log_store_id: str | None = None

    for idx, raw_event in enumerate(events):
        # ------------------------------------------------------------------
        # 1. Validate against EventIn schema
        # ------------------------------------------------------------------
        try:
            validated: EventIn = EventIn.model_validate(raw_event)
        except PydanticValidationError as exc:
            event_id_hint: str | None = raw_event.get("event_id") if isinstance(raw_event, dict) else None
            validation_errors.append(
                ValidationError(
                    event_id=event_id_hint,
                    error=f"Validation failed at index {idx}: {exc.error_count()} error(s) — {exc.errors()[0]['msg']}"
                    if exc.errors()
                    else f"Validation failed at index {idx}: {exc!s}",
                )
            )
            logger.warning(
                "Validation error at index %d | trace_id=%s | event_id=%s | errors=%s",
                idx,
                trace_id,
                raw_event.get("event_id") if isinstance(raw_event, dict) else None,
                exc.errors(),
            )
            continue
        except Exception as exc:  # noqa: BLE001 — catch-all for truly unexpected shapes
            event_id_hint = raw_event.get("event_id") if isinstance(raw_event, dict) else None
            validation_errors.append(
                ValidationError(
                    event_id=event_id_hint,
                    error=f"Unexpected validation error at index {idx}: {exc!s}",
                )
            )
            logger.exception(
                "Unexpected error validating event at index %d | trace_id=%s",
                idx,
                trace_id,
            )
            continue

        # Capture store_id for structured log
        if log_store_id is None:
            log_store_id = validated.store_id

        # ------------------------------------------------------------------
        # 2. Attempt INSERT — catch IntegrityError for dedup
        # ------------------------------------------------------------------
        orm_event: Event = _event_in_to_orm(validated)

        # Skip BILLING_QUEUE_ABANDON if a correlated POS transaction follows within 5 minutes
        if validated.event_type.value == "BILLING_QUEUE_ABANDON":
            from app.models import PosTransaction
            from datetime import timedelta
            from sqlalchemy import select, func
            has_pos_stmt = (
                select(func.count())
                .select_from(PosTransaction)
                .where(
                    PosTransaction.store_id == validated.store_id,
                    PosTransaction.correlated_visitor_id == validated.visitor_id,
                    PosTransaction.timestamp >= validated.timestamp,
                    PosTransaction.timestamp <= validated.timestamp + timedelta(minutes=5)
                )
            )
            has_pos = (await db.execute(has_pos_stmt)).scalar_one() or 0
            if has_pos > 0:
                logger.info(
                    "Skipping BILLING_QUEUE_ABANDON for visitor %s as a correlated POS transaction follows within 5 minutes.",
                    validated.visitor_id
                )
                accepted += 1
                continue

        try:
            async with db.begin_nested():
                db.add(orm_event)
                await db.flush()  # push to DB to trigger constraint checks
            accepted += 1
        except IntegrityError:
            duplicates_skipped += 1
            logger.debug(
                "Duplicate event_id skipped | trace_id=%s | event_id=%s",
                trace_id,
                validated.event_id,
            )

    # ------------------------------------------------------------------
    # 3. Commit all successfully flushed rows in one transaction
    # ------------------------------------------------------------------
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Failed to commit ingestion batch | trace_id=%s", trace_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database commit failed. No events were persisted.",
        )

    # ------------------------------------------------------------------
    # 4. Build response and emit structured log
    # ------------------------------------------------------------------
    latency_ms: float = (time.perf_counter_ns() - start_ns) / 1_000_000

    logger.info(
        "Ingestion complete | trace_id=%s | store_id=%s | accepted=%d | "
        "duplicates_skipped=%d | validation_errors=%d | latency_ms=%.2f",
        trace_id,
        log_store_id or "N/A",
        accepted,
        duplicates_skipped,
        len(validation_errors),
        latency_ms,
    )

    return IngestResponse(
        accepted=accepted,
        duplicates_skipped=duplicates_skipped,
        validation_errors=validation_errors,
        trace_id=trace_id,
    )
