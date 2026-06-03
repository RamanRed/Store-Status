"""
Frame snapshot cache — stores and retrieves latest JPEG frame per camera.

Storage: Redis keys with 5-minute TTL (auto-expire if pipeline stops).
Index:   PostgreSQL/SQLite frame_snapshot_index table (metadata only).
"""

import cv2
import numpy as np
from datetime import datetime
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import FrameSnapshotIndex

SNAPSHOT_TTL_SECONDS = 300   # 5 minutes — auto-expire if pipeline goes silent
SNAPSHOT_JPEG_QUALITY = 75   # balance size vs. quality


def redis_key(camera_id: str) -> str:
    """Get the Redis key where JPEG bytes are stored for a camera."""
    return f"snapshot:{camera_id}:frame"


async def save_snapshot(
    redis: Redis,
    db: AsyncSession,
    camera_id: str,
    store_id: str,
    frame: np.ndarray,
    frame_number: int,
    captured_at: datetime,
    detection_count: int = 0,
) -> None:
    """
    Encode frame as JPEG and store in Redis. Update index in PostgreSQL/SQLite.
    Called by pipeline/detect.py after every Nth frame (every 30 frames = 2s at 15fps).
    """
    try:
        # Encode to JPEG bytes
        success, buffer = cv2.imencode(
            ".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, SNAPSHOT_JPEG_QUALITY]
        )
        if not success:
            return

        jpeg_bytes = buffer.tobytes()
        key = redis_key(camera_id)

        # Store in Redis with TTL
        await redis.setex(key, SNAPSHOT_TTL_SECONDS, jpeg_bytes)

        # Detect dialect via engine URL — compatible with SQLAlchemy 2.x async sessions
        engine = db.get_bind()
        dialect_name = "sqlite"
        if engine is not None:
            dialect_name = engine.dialect.name
        else:
            # Fallback: inspect the engine on the session factory
            try:
                dialect_name = db.sync_session.bind.dialect.name  # type: ignore[union-attr]
            except Exception:
                pass

        if dialect_name == "postgresql":
            from sqlalchemy.dialects.postgresql import insert as pg_insert
            stmt = pg_insert(FrameSnapshotIndex).values(
                camera_id=camera_id,
                store_id=store_id,
                frame_number=frame_number,
                captured_at=captured_at,
                redis_key=key,
                width=frame.shape[1],
                height=frame.shape[0],
                detection_count=detection_count,
            ).on_conflict_do_update(
                index_elements=["camera_id"],
                set_={
                    "frame_number": frame_number,
                    "captured_at": captured_at,
                    "detection_count": detection_count,
                    "width": frame.shape[1],
                    "height": frame.shape[0],
                }
            )
            await db.execute(stmt)
        else:
            # SQLite / other engines — use ORM upsert
            existing = await db.get(FrameSnapshotIndex, camera_id)
            if existing:
                existing.frame_number = frame_number
                existing.captured_at = captured_at
                existing.redis_key = key
                existing.width = frame.shape[1]
                existing.height = frame.shape[0]
                existing.detection_count = detection_count
            else:
                new_idx = FrameSnapshotIndex(
                    camera_id=camera_id,
                    store_id=store_id,
                    frame_number=frame_number,
                    captured_at=captured_at,
                    redis_key=key,
                    width=frame.shape[1],
                    height=frame.shape[0],
                    detection_count=detection_count,
                )
                db.add(new_idx)
        await db.commit()
    except Exception:
        # Avoid crashing pipeline if database snapshot index update fails
        import logging
        logging.getLogger(__name__).exception("Failed to save frame snapshot")


async def get_snapshot(redis: Redis, camera_id: str) -> bytes | None:
    """Retrieve latest JPEG bytes for a camera. Returns None if expired or missing."""
    key = redis_key(camera_id)
    return await redis.get(key)
