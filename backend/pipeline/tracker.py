"""
ByteTrack wrapper with Re-ID, zone dwell tracking, and visitor management.

Each camera gets its own TrackerState instance to maintain independent
tracking state. Visitor IDs follow the format VIS_XXXXXX (hex).
"""

from __future__ import annotations

import logging
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import supervision as sv

from app.schemas import EventType
from pipeline.emit import EventWriter, build_event

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

DWELL_EMIT_INTERVAL_S = 30  # Emit ZONE_DWELL every 30s of continuous presence
VISITOR_ID_FMT = "VIS_{:06x}"


# ---------------------------------------------------------------------------
# Zone helpers
# ---------------------------------------------------------------------------

def get_zone(
    bbox: tuple[int, int, int, int],
    camera_type: str,
    store_layout: dict[str, Any],
) -> str | None:
    """
    Determine which zone a bounding box centroid falls in based on camera type.

    For entry cameras: returns 'ENTRY_ZONE'
    For billing cameras: returns 'BILLING_ZONE'
    For floor cameras: looks up zone from store_layout based on spatial position.
    """
    x1, y1, x2, y2 = bbox
    cx = (x1 + x2) // 2
    cy = (y1 + y2) // 2

    if camera_type == "entry":
        return "ENTRY_ZONE"
    elif camera_type == "billing":
        return "BILLING_ZONE"

    # Floor camera — match centroid against defined zones
    zones = store_layout.get("zones", [])
    for zone_def in zones:
        zx1 = zone_def.get("x1", 0)
        zy1 = zone_def.get("y1", 0)
        zx2 = zone_def.get("x2", 9999)
        zy2 = zone_def.get("y2", 9999)
        if zx1 <= cx <= zx2 and zy1 <= cy <= zy2:
            return zone_def.get("zone_id", "UNKNOWN_ZONE")

    return "FLOOR_ZONE"


# ---------------------------------------------------------------------------
# Per-Camera Tracker State
# ---------------------------------------------------------------------------

@dataclass
class TrackerState:
    """
    Manages tracking state for a single camera.

    Wraps supervision.ByteTrack and maintains:
    - visitor_id assignment per tracker_id
    - Exit history for re-entry detection
    - Zone dwell timers for ZONE_DWELL event emission
    - Entry/exit direction detection via centroid history
    """

    store_id: str
    camera_id: str
    camera_type: str  # "entry" | "floor" | "billing"
    store_layout: dict[str, Any] = field(default_factory=dict)
    event_writer: EventWriter | None = None
    redis_client: Any = None

    # Internal state
    _byte_tracker: sv.ByteTrack = field(default=None)  # type: ignore[assignment]
    _visitor_map: dict[int, str] = field(default_factory=dict)
    _next_visitor_idx: int = field(default=1)
    _exited_visitors: set[str] = field(default_factory=set)
    _zone_entry_times: dict[str, dict[str, datetime]] = field(
        default_factory=lambda: defaultdict(dict)
    )
    _last_dwell_emit: dict[str, dict[str, datetime]] = field(
        default_factory=lambda: defaultdict(dict)
    )
    _centroid_history: dict[int, list[float]] = field(
        default_factory=lambda: defaultdict(list)
    )
    _session_seq: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    _entry_emitted: set[str] = field(default_factory=set)

    def __post_init__(self) -> None:
        self.last_tracked: Any = []
        if self._byte_tracker is None:
            self._byte_tracker = sv.ByteTrack(
                track_activation_threshold=0.25,
                lost_track_buffer=30,
                minimum_matching_threshold=0.8,
                frame_rate=15,
            )

    # -- Public API ---------------------------------------------------------

    async def update(
        self,
        detections: sv.Detections,
        frame: Any,
        frame_timestamp: datetime,
        frame_height: int,
    ) -> list[dict[str, Any]]:
        """
        Update tracker with new detections and emit events.

        Returns list of emitted event dicts.
        """
        events: list[dict[str, Any]] = []

        if len(detections) == 0:
            self.last_tracked = []
            return events

        tracked = self._byte_tracker.update_with_detections(detections)
        self.last_tracked = tracked


        # Count billing queue depth: how many tracked people (excluding staff) are currently in the billing zone
        billing_zone_people_count = 0
        for i in range(len(tracked)):
            bbox = tuple(int(v) for v in tracked.xyxy[i])
            zone = get_zone(bbox, self.camera_type, self.store_layout)
            is_staff = False
            if hasattr(tracked, "data") and "is_staff" in (tracked.data or {}):
                is_staff = bool(tracked.data["is_staff"][i])
            if zone and "BILLING" in zone.upper() and not is_staff:
                billing_zone_people_count += 1

        for i in range(len(tracked)):
            tracker_id = int(tracked.tracker_id[i])
            bbox = tuple(int(v) for v in tracked.xyxy[i])
            confidence = float(tracked.confidence[i])

            # Assign visitor_id
            visitor_id = await self._get_or_assign_visitor(tracker_id)

            # Check staff via HSV (delegated to detect.py, passed as attribute)
            is_staff = False
            if hasattr(tracked, "data") and "is_staff" in (tracked.data or {}):
                is_staff = bool(tracked.data["is_staff"][i])

            # Get zone
            zone = get_zone(bbox, self.camera_type, self.store_layout)

            # Increment session sequence
            self._session_seq[visitor_id] += 1
            seq = self._session_seq[visitor_id]

            # Entry/Exit direction detection (entry cameras only)
            if self.camera_type == "entry":
                entry_exit_events = await self._detect_entry_exit(
                    tracker_id, bbox, frame_height, frame_timestamp,
                    visitor_id, is_staff, confidence, seq,
                )
                events.extend(entry_exit_events)
            else:
                # Floor/billing cameras — zone events
                zone_events = self._handle_zone_tracking(
                    visitor_id, zone, frame_timestamp,
                    is_staff, confidence, seq, bbox,
                    billing_zone_people_count,
                )
                events.extend(zone_events)

        # Emit events via writer
        if self.event_writer and events:
            self.event_writer.emit_many(events)

        return events

    # -- Visitor Management -------------------------------------------------

    async def _get_or_assign_visitor(self, tracker_id: int) -> str:
        """Get existing visitor_id or assign a new one for this tracker_id."""
        if tracker_id not in self._visitor_map:
            visitor_id = None
            if self.camera_type != "entry" and self.redis_client:
                try:
                    val = await self.redis_client.get(f"pipeline:last_exit:{self.store_id}")
                    if val:
                        visitor_id = val.decode("utf-8")
                        await self.redis_client.delete(f"pipeline:last_exit:{self.store_id}")
                        logger.info("Deduplicated visitor across cameras: reused visitor_id %s for tracker_id %d", visitor_id, tracker_id)
                except Exception:
                    logger.exception("Failed to look up or delete last exit key in Redis")
            
            if not visitor_id:
                visitor_id = VISITOR_ID_FMT.format(self._next_visitor_idx)
                self._next_visitor_idx += 1
            self._visitor_map[tracker_id] = visitor_id
        return self._visitor_map[tracker_id]

    # -- Entry/Exit Detection -----------------------------------------------

    async def _detect_entry_exit(
        self,
        tracker_id: int,
        bbox: tuple[int, ...],
        frame_height: int,
        timestamp: datetime,
        visitor_id: str,
        is_staff: bool,
        confidence: float,
        session_seq: int,
    ) -> list[dict[str, Any]]:
        """Detect ENTRY/EXIT/REENTRY based on centroid crossing midline."""
        events: list[dict[str, Any]] = []
        _, y1, _, y2 = bbox
        cy = (y1 + y2) / 2.0
        entry_line_y = frame_height * 0.5

        # Maintain centroid history (last 5 frames)
        history = self._centroid_history[tracker_id]
        history.append(cy)
        if len(history) > 5:
            history.pop(0)

        if len(history) < 2:
            return events

        prev_cy = history[-2]
        curr_cy = history[-1]

        # Top-to-bottom crossing → ENTRY (or REENTRY)
        if prev_cy < entry_line_y <= curr_cy:
            if visitor_id in self._exited_visitors:
                # Re-entry
                event = build_event(
                    store_id=self.store_id,
                    camera_id=self.camera_id,
                    visitor_id=visitor_id,
                    event_type=EventType.REENTRY,
                    timestamp=timestamp,
                    zone_id="ENTRY_ZONE",
                    is_staff=is_staff,
                    confidence=confidence,
                    session_seq=session_seq,
                )
                self._exited_visitors.discard(visitor_id)
            else:
                event = build_event(
                    store_id=self.store_id,
                    camera_id=self.camera_id,
                    visitor_id=visitor_id,
                    event_type=EventType.ENTRY,
                    timestamp=timestamp,
                    zone_id="ENTRY_ZONE",
                    is_staff=is_staff,
                    confidence=confidence,
                    session_seq=session_seq,
                )
            self._entry_emitted.add(visitor_id)
            events.append(event)

        # Bottom-to-top crossing → EXIT
        elif prev_cy >= entry_line_y > curr_cy:
            if visitor_id in self._entry_emitted:
                event = build_event(
                    store_id=self.store_id,
                    camera_id=self.camera_id,
                    visitor_id=visitor_id,
                    event_type=EventType.EXIT,
                    timestamp=timestamp,
                    zone_id="ENTRY_ZONE",
                    is_staff=is_staff,
                    confidence=confidence,
                    session_seq=session_seq,
                )
                self._exited_visitors.add(visitor_id)
                events.append(event)
                if self.redis_client:
                    try:
                        await self.redis_client.setex(f"pipeline:last_exit:{self.store_id}", 20, visitor_id)
                        logger.info("Recorded exit in Redis: visitor_id %s for store %s", visitor_id, self.store_id)
                    except Exception:
                        logger.exception("Failed to write last exit key to Redis")

        return events

    # -- Zone Tracking ------------------------------------------------------

    def _handle_zone_tracking(
        self,
        visitor_id: str,
        zone: str | None,
        timestamp: datetime,
        is_staff: bool,
        confidence: float,
        session_seq: int,
        bbox: tuple[int, ...],
        queue_depth: int | None = None,
    ) -> list[dict[str, Any]]:
        """Handle ZONE_ENTER, ZONE_EXIT, ZONE_DWELL, and billing queue events."""
        events: list[dict[str, Any]] = []

        if zone is None:
            return events

        current_zones = self._zone_entry_times.get(visitor_id, {})

        # Check if visitor entered a new zone
        if zone not in current_zones:
            # Emit ZONE_EXIT / BILLING_QUEUE_ABANDON for any previous zones
            for prev_zone in list(current_zones.keys()):
                if prev_zone != zone:
                    enter_time = current_zones.pop(prev_zone)
                    dwell_ms = int((timestamp - enter_time).total_seconds() * 1000)
                    
                    event_type = EventType.ZONE_EXIT
                    if "BILLING" in prev_zone.upper():
                        event_type = EventType.BILLING_QUEUE_ABANDON

                    events.append(build_event(
                        store_id=self.store_id,
                        camera_id=self.camera_id,
                        visitor_id=visitor_id,
                        event_type=event_type,
                        timestamp=timestamp,
                        zone_id=prev_zone,
                        dwell_ms=dwell_ms,
                        is_staff=is_staff,
                        confidence=confidence,
                        session_seq=session_seq,
                        queue_depth=queue_depth if event_type == EventType.BILLING_QUEUE_ABANDON else None,
                    ))

            # Emit ZONE_ENTER / BILLING_QUEUE_JOIN
            self._zone_entry_times[visitor_id][zone] = timestamp
            self._last_dwell_emit[visitor_id][zone] = timestamp

            event_type = EventType.ZONE_ENTER
            # Special handling for billing zone
            if "BILLING" in zone.upper():
                event_type = EventType.BILLING_QUEUE_JOIN

            events.append(build_event(
                store_id=self.store_id,
                camera_id=self.camera_id,
                visitor_id=visitor_id,
                event_type=event_type,
                timestamp=timestamp,
                zone_id=zone,
                is_staff=is_staff,
                confidence=confidence,
                session_seq=session_seq,
                queue_depth=queue_depth if event_type == EventType.BILLING_QUEUE_JOIN else None,
            ))

        else:
            # Already in zone — check for periodic ZONE_DWELL emission
            last_emit = self._last_dwell_emit.get(visitor_id, {}).get(zone)
            if last_emit and (timestamp - last_emit) >= timedelta(
                seconds=DWELL_EMIT_INTERVAL_S
            ):
                enter_time = current_zones[zone]
                dwell_ms = int((timestamp - enter_time).total_seconds() * 1000)
                events.append(build_event(
                    store_id=self.store_id,
                    camera_id=self.camera_id,
                    visitor_id=visitor_id,
                    event_type=EventType.ZONE_DWELL,
                    timestamp=timestamp,
                    zone_id=zone,
                    dwell_ms=dwell_ms,
                    is_staff=is_staff,
                    confidence=confidence,
                    session_seq=session_seq,
                    queue_depth=queue_depth if "BILLING" in zone.upper() else None,
                ))
                self._last_dwell_emit[visitor_id][zone] = timestamp

        return events
