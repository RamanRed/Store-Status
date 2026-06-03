"""
Event schema builder and .jsonl writer for the CV detection pipeline.

Builds event dictionaries matching the Purplle Tech Challenge schema,
writes them to data/sample_events.jsonl, and optionally POSTs to the
ingestion API in batches.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from app.schemas import EventType

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

_DATA_DIR = Path(__file__).resolve().parent.parent / "data"
_DATA_DIR.mkdir(parents=True, exist_ok=True)
EVENTS_FILE = _DATA_DIR / "sample_events.jsonl"

import os
API_BASE_URL = os.getenv("API_BASE_URL", "http://localhost:8000/api/v1")
INGEST_BATCH_SIZE = 5


# ---------------------------------------------------------------------------
# Event Builder
# ---------------------------------------------------------------------------

def build_event(
    *,
    store_id: str,
    camera_id: str,
    visitor_id: str,
    event_type: EventType | str,
    timestamp: datetime,
    zone_id: str | None = None,
    dwell_ms: int = 0,
    is_staff: bool = False,
    confidence: float = 0.5,
    queue_depth: int | None = None,
    sku_zone: str | None = None,
    session_seq: int = 0,
) -> dict[str, Any]:
    """Build a single event dict matching the challenge schema."""
    event_type_str = (
        event_type.value if isinstance(event_type, EventType) else str(event_type)
    )
    return {
        "event_id": str(uuid.uuid4()),
        "store_id": store_id,
        "camera_id": camera_id,
        "visitor_id": visitor_id,
        "event_type": event_type_str,
        "timestamp": timestamp.isoformat(),
        "zone_id": zone_id,
        "dwell_ms": dwell_ms,
        "is_staff": is_staff,
        "confidence": round(confidence, 4),
        "queue_depth": queue_depth,
        "sku_zone": sku_zone,
        "session_seq": session_seq,
    }


# ---------------------------------------------------------------------------
# JSONL Writer
# ---------------------------------------------------------------------------

class EventWriter:
    """
    Buffers events and writes them to a .jsonl file.

    Optionally posts batches to the ingestion API for real-time processing.
    """

    def __init__(
        self,
        output_path: Path = EVENTS_FILE,
        api_url: str | None = API_BASE_URL,
        batch_size: int = INGEST_BATCH_SIZE,
    ) -> None:
        self._output_path = output_path
        self._api_url = api_url
        self._batch_size = batch_size
        self._buffer: list[dict[str, Any]] = []
        self._total_written = 0

    # -- Public API ---------------------------------------------------------

    def emit(self, event: dict[str, Any]) -> None:
        """Add an event to the buffer. Flushes when batch size is reached."""
        self._buffer.append(event)
        if len(self._buffer) >= self._batch_size:
            self.flush()

    def emit_many(self, events: Sequence[dict[str, Any]]) -> None:
        """Add multiple events to the buffer."""
        for event in events:
            self.emit(event)

    def flush(self) -> None:
        """Write buffered events to disk and optionally POST to API."""
        if not self._buffer:
            return

        # Write to .jsonl
        with open(self._output_path, "a", encoding="utf-8") as f:
            for event in self._buffer:
                f.write(json.dumps(event, default=str) + "\n")

        count = len(self._buffer)
        self._total_written += count
        logger.info(
            "Flushed %d events to %s (total: %d)",
            count,
            self._output_path.name,
            self._total_written,
        )

        # POST to ingestion API (best-effort)
        if self._api_url:
            self._post_to_api(list(self._buffer))

        self._buffer.clear()

    @property
    def total_written(self) -> int:
        """Total number of events written so far."""
        return self._total_written

    # -- Internal -----------------------------------------------------------

    def _post_to_api(self, events: list[dict[str, Any]]) -> None:
        """POST a batch of events to the ingestion endpoint (best-effort)."""
        url = f"{self._api_url}/events/ingest"
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(url, json=events)
                if resp.status_code == 200:
                    data = resp.json()
                    logger.info(
                        "Ingestion API accepted=%d duplicates=%d",
                        data.get("accepted", 0),
                        data.get("duplicates_skipped", 0),
                    )
                else:
                    logger.warning(
                        "Ingestion API returned %d: %s",
                        resp.status_code,
                        resp.text[:200],
                    )
        except httpx.ConnectError:
            logger.debug("Ingestion API not available — events saved to JSONL only")
        except Exception:
            logger.exception("Failed to POST events to ingestion API")

    def __enter__(self) -> EventWriter:
        return self

    def __exit__(self, *_: object) -> None:
        self.flush()
