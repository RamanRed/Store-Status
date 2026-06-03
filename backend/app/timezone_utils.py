"""
Timezone conversion utilities for the Store Intelligence pipeline.

All events stored in the database use TIMESTAMPTZ (UTC-aware).
This module converts between UTC and store-local time for display
and for clip_start_time calculations.
"""

import pytz
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

DEFAULT_TIMEZONE = "Asia/Kolkata"


def to_utc(dt: datetime, store_tz: str) -> datetime:
    """Convert a naive local datetime to UTC-aware datetime."""
    tz = ZoneInfo(store_tz)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt.astimezone(timezone.utc)


def to_local(dt: datetime, store_tz: str) -> datetime:
    """Convert a UTC-aware datetime to store-local timezone."""
    tz = ZoneInfo(store_tz)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(tz)


def frame_to_utc(
    frame_number: int,
    fps: float,
    clip_start_utc: datetime,
) -> datetime:
    """
    Convert a frame number to a UTC timestamp.

    Args:
        frame_number: Zero-indexed frame number.
        fps: Video frames per second (typically 15).
        clip_start_utc: UTC datetime when the clip recording started.

    Returns:
        UTC-aware datetime for this frame.
    """
    from datetime import timedelta
    offset_seconds = frame_number / fps
    return clip_start_utc + timedelta(seconds=offset_seconds)


def get_store_timezone(store_id: str, camera_registry: dict) -> str:
    """
    Look up the IANA timezone for a given store from the camera registry.
    Falls back to DEFAULT_TIMEZONE if not found.
    """
    return camera_registry.get(store_id, {}).get("timezone", DEFAULT_TIMEZONE)


def format_local_time(dt: datetime, store_tz: str) -> str:
    """Format a UTC datetime as a local time string for logging."""
    local = to_local(dt, store_tz)
    return local.strftime("%Y-%m-%d %H:%M:%S %Z")
