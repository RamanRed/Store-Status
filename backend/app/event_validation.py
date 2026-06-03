"""
Event validation and export router for the Store Intelligence API.
Validates visitor tracking events against the Purplle hackathon schema and exports compliant JSONL logs.
"""

from __future__ import annotations

import logging
import json
from datetime import datetime
from typing import Any
import uuid

from fastapi import APIRouter, Depends, HTTPException, status, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import Event

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stores", tags=["event-logs"])


@router.get(
    "/{store_id}/events",
    status_code=status.HTTP_200_OK,
    summary="Get paginated visitor events with optional filters",
)
async def get_events(
    store_id: str,
    event_type: str | None = Query(None),
    camera_id: str | None = Query(None),
    visitor_id: str | None = Query(None),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Retrieve paginated visitor tracking events, filtered by type, camera, or visitor."""
    stmt = select(Event).where(Event.store_id == store_id)

    if event_type:
        stmt = stmt.where(Event.event_type == event_type)
    if camera_id:
        stmt = stmt.where(Event.camera_id == camera_id)
    if visitor_id:
        stmt = stmt.where(Event.visitor_id == visitor_id)

    stmt = stmt.order_by(Event.timestamp.desc()).offset(offset).limit(limit)
    result = await db.execute(stmt)
    rows = result.scalars().all()

    # Convert to schema structure
    events_list = []
    for r in rows:
        events_list.append({
            "event_id": r.event_id,
            "store_id": r.store_id,
            "camera_id": r.camera_id,
            "visitor_id": r.visitor_id,
            "event_type": r.event_type,
            "timestamp": r.timestamp.isoformat() if r.timestamp else None,
            "zone_id": r.zone_id,
            "dwell_ms": r.dwell_ms,
            "is_staff": r.is_staff,
            "confidence": r.confidence,
            "metadata": {
                "queue_depth": r.queue_depth,
                "sku_zone": r.sku_zone,
                "session_seq": r.session_seq,
            }
        })

    return {
        "store_id": store_id,
        "count": len(events_list),
        "limit": limit,
        "offset": offset,
        "events": events_list,
    }


@router.get(
    "/{store_id}/events/validate",
    status_code=status.HTTP_200_OK,
    summary="Validate all events for a store against the hackathon schema",
)
async def validate_store_events(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Run validation checks on all events in the store and return a completeness report."""
    stmt = select(Event).where(Event.store_id == store_id)
    result = await db.execute(stmt)
    events = result.scalars().all()

    total_events = len(events)
    fully_valid_count = 0
    errors_list = []

    # Completeness counts
    counts = {
        "event_id": 0,
        "store_id": 0,
        "camera_id": 0,
        "visitor_id": 0,
        "event_type": 0,
        "timestamp": 0,
        "confidence": 0,
        "zone_id": 0,
        "dwell_ms": 0,
        "session_seq": 0,
    }

    for ev in events:
        ev_errors = []

        # Validate required fields (cannot be null or empty)
        if ev.event_id:
            try:
                # Ensure it is a valid UUID
                uuid.UUID(ev.event_id, version=4)
                counts["event_id"] += 1
            except ValueError:
                ev_errors.append("event_id is not a valid UUID v4")
        else:
            ev_errors.append("event_id is missing")

        if ev.store_id:
            counts["store_id"] += 1
        else:
            ev_errors.append("store_id is missing")

        if ev.camera_id:
            counts["camera_id"] += 1
        else:
            ev_errors.append("camera_id is missing")

        if ev.visitor_id:
            counts["visitor_id"] += 1
        else:
            ev_errors.append("visitor_id is missing")

        if ev.event_type:
            counts["event_type"] += 1
            valid_types = ["ENTRY", "EXIT", "ZONE_ENTER", "ZONE_EXIT", "ZONE_DWELL", "BILLING_QUEUE_JOIN", "BILLING_QUEUE_ABANDON", "REENTRY"]
            if ev.event_type not in valid_types:
                ev_errors.append(f"event_type '{ev.event_type}' is not a valid EventType")
        else:
            ev_errors.append("event_type is missing")

        if ev.timestamp:
            counts["timestamp"] += 1
        else:
            ev_errors.append("timestamp is missing")

        if ev.confidence is not None:
            if 0.0 <= ev.confidence <= 1.0:
                counts["confidence"] += 1
            else:
                ev_errors.append(f"confidence {ev.confidence} is out of bounds (0.0 to 1.0)")
        else:
            ev_errors.append("confidence is missing")

        # Optional/conditional fields validation
        if ev.zone_id:
            counts["zone_id"] += 1

        if ev.dwell_ms is not None:
            if ev.dwell_ms >= 0:
                counts["dwell_ms"] += 1
            else:
                ev_errors.append(f"dwell_ms {ev.dwell_ms} cannot be negative")

        if ev.session_seq is not None:
            if ev.session_seq >= 0:
                counts["session_seq"] += 1
            else:
                ev_errors.append(f"session_seq {ev.session_seq} cannot be negative")

        # Final check
        if len(ev_errors) == 0:
            fully_valid_count += 1
        else:
            errors_list.append({
                "event_id": ev.event_id,
                "visitor_id": ev.visitor_id,
                "event_type": ev.event_type,
                "errors": ev_errors,
            })

    # Calculate percentages
    completeness = {}
    for field, cnt in counts.items():
        completeness[field] = round((cnt / total_events) * 100, 1) if total_events > 0 else 0.0

    return {
        "store_id": store_id,
        "total_events": total_events,
        "fully_valid_count": fully_valid_count,
        "invalid_count": total_events - fully_valid_count,
        "completeness_percentage": completeness,
        "validation_errors": errors_list,
    }


@router.get(
    "/{store_id}/events/export",
    summary="Export all store events in compliant JSONL format",
)
async def export_store_events(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Streams all events for the store as a downloadable .jsonl file in compliant format."""
    async def event_generator():
        stmt = select(Event).where(Event.store_id == store_id).order_by(Event.timestamp.asc())
        result = await db.execute(stmt)
        # Process database rows in memory or yield chunks
        # To avoid keeping thousands in memory, fetch in batches if required,
        # but scalars().all() is fine for common hackathon datasets.
        events = result.scalars().all()

        for ev in events:
            ev_data = {
                "event_id": ev.event_id,
                "store_id": ev.store_id,
                "camera_id": ev.camera_id,
                "visitor_id": ev.visitor_id,
                "event_type": ev.event_type,
                "timestamp": ev.timestamp.isoformat() if ev.timestamp else None,
                "zone_id": ev.zone_id,
                "dwell_ms": ev.dwell_ms,
                "is_staff": ev.is_staff,
                "confidence": round(ev.confidence, 4) if ev.confidence is not None else 0.0,
                "metadata": {
                    "queue_depth": ev.queue_depth,
                    "sku_zone": ev.sku_zone,
                    "session_seq": ev.session_seq,
                }
            }
            yield json.dumps(ev_data) + "\n"

    headers = {
        "Content-Disposition": f"attachment; filename=store_{store_id}_events.jsonl",
        "Content-Type": "application/jsonlines",
    }
    return StreamingResponse(event_generator(), headers=headers)
