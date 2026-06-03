"""
Camera registry CRUD and operational controller router for the Store Intelligence API.

Endpoints:
    - POST   /cameras                    → Register a new camera
    - GET    /cameras                    → List all cameras (optional filter: store_id)
    - GET    /cameras/{camera_id}        → Get single camera details
    - PATCH  /cameras/{camera_id}        → Update camera label, source, timezone, active status
    - DELETE /cameras/{camera_id}        → Soft-deactivate camera (sets is_active=False)
    - POST   /cameras/{camera_id}/pause  → Pause pipeline for this camera
    - POST   /cameras/{camera_id}/resume → Resume pipeline from paused frame
    - GET    /cameras/{camera_id}/snapshot → Fetch latest cached JPEG frame from Redis
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import asyncio

import yaml
from fastapi import APIRouter, Depends, HTTPException, status, Body
from fastapi.responses import Response, StreamingResponse
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
import io
import cv2
import numpy as np
import torch

from app.database import get_db, get_redis
from app.models import CameraRegistry, FrameSnapshotIndex
from app.schemas import CameraIn, CameraOut, CameraUpdateIn, CameraSourceType
from app.log_drain import log_event

# ---------------------------------------------------------------------------
# Path resolution for video sources
# ---------------------------------------------------------------------------

# backend/ directory
_BACKEND_DIR = Path(__file__).resolve().parent.parent
# project root (parent of backend/)
_PROJECT_ROOT = _BACKEND_DIR.parent


def resolve_video_source(source: str) -> str | int:
    """Resolve a video source string to an OpenCV-compatible path or device index.

    - Pure digits → webcam device index (int)
    - RTSP/HTTP URLs → passed through as-is
    - Relative file paths → resolved against CWD first, then backend/, then project root
    - Absolute paths → passed through as-is
    """
    src = source.strip()
    if src.isdigit():
        return int(src)
    # Network streams — pass through
    if src.startswith(("rtsp://", "http://", "https://")):
        return src
    # Absolute path — use as-is
    p = Path(src)
    if p.is_absolute():
        return str(p)
    # Relative path — try multiple base directories
    for base in (Path.cwd(), _BACKEND_DIR, _PROJECT_ROOT):
        candidate = base / src
        if candidate.exists():
            return str(candidate)
    # Fallback: return as-is and let OpenCV report the error
    return src

# ---------------------------------------------------------------------------
# Lazy Load YOLO Models & Live MJPEG Generator
# ---------------------------------------------------------------------------

_weapon_model = None
_people_model = None

def get_yolo_models():
    global _weapon_model, _people_model
    if _weapon_model is None:
        from ultralytics import YOLO
        import os
        PROJECT_ROOT = Path(__file__).resolve().parent.parent
        if not (PROJECT_ROOT / "models").exists() and (PROJECT_ROOT.parent / "models").exists():
            PROJECT_ROOT = PROJECT_ROOT.parent
        WEAPON_MODEL_PATH = os.getenv("WEAPON_MODEL_PATH", str(PROJECT_ROOT / "models" / "weapon" / "best.pt"))
        PEOPLE_MODEL_PATH = os.getenv("PEOPLE_MODEL_PATH", "yolo11s.pt")

        # Resolve relative model paths to absolute paths relative to CWD, PROJECT_ROOT or backend folder
        def resolve_model(path_str: str) -> str:
            path_obj = Path(path_str)
            if path_obj.is_absolute():
                return path_str
            for base in (Path.cwd(), PROJECT_ROOT, PROJECT_ROOT / "backend"):
                candidate = base / path_obj
                if candidate.exists():
                    return str(candidate)
            return path_str

        WEAPON_MODEL_PATH = resolve_model(WEAPON_MODEL_PATH)
        PEOPLE_MODEL_PATH = resolve_model(PEOPLE_MODEL_PATH)

        logger.info(f"Loading YOLO models lazily: weapon={WEAPON_MODEL_PATH}, people={PEOPLE_MODEL_PATH}...")
        _weapon_model = YOLO(WEAPON_MODEL_PATH)
        _people_model = YOLO(PEOPLE_MODEL_PATH)
        logger.info("YOLO models loaded successfully.")
    return _weapon_model, _people_model


async def mjpeg_stream_generator(camera_id: str, video_source: str):
    import traceback
    try:
        # Resolve source (handles relative paths like 'data/CAM_1.mp4')
        cap_source = resolve_video_source(video_source)

        cap = cv2.VideoCapture(cap_source)
        if not cap.isOpened():
            with open("stream_error.log", "a") as f:
                f.write(f"[{camera_id}] Cannot open stream source: {video_source}\n")
            logger.error(f"Cannot open stream source: {video_source}")
            return

        try:
            weapon_model, people_model = get_yolo_models()
        except Exception as e:
            with open("stream_error.log", "a") as f:
                f.write(f"[{camera_id}] Failed to load models for streaming:\n{traceback.format_exc()}\n")
            logger.exception("Failed to load models for streaming")
            cap.release()
            return
    except Exception as e:
        with open("stream_error.log", "a") as f:
            f.write(f"[{camera_id}] Setup failed:\n{traceback.format_exc()}\n")
        raise


    frame_number = 0
    try:
        while True:
            try:
                ret, frame = await asyncio.to_thread(cap.read)
                if not ret:
                    # If it's a file, loop back to start
                    if isinstance(cap_source, str) and not cap_source.startswith("rtsp://") and not cap_source.startswith("http://") and not cap_source.startswith("https://") and Path(cap_source).exists():
                        await asyncio.to_thread(cap.set, cv2.CAP_PROP_POS_FRAMES, 0)
                        continue
                    else:
                        # Network or webcam dropped, try to reconnect
                        await asyncio.sleep(2.0)
                        await asyncio.to_thread(cap.release)
                        cap = await asyncio.to_thread(cv2.VideoCapture, cap_source)
                        continue

                frame_number += 1

                # Downsample frame for real-time processing to save CPU/GPU if needed
                h, w = frame.shape[:2]
                if w > 640:
                    scale = 640 / w
                    frame_resized = cv2.resize(frame, (640, int(h * scale)))
                else:
                    frame_resized = frame.copy()

                # Run YOLO models in a separate thread
                def run_inference(f):
                    with torch.no_grad():
                        w_res = weapon_model(f, conf=0.40, verbose=False)
                        p_res = people_model(f, classes=[0], conf=0.15, verbose=False)
                    return w_res, p_res

                weapon_results, people_results = await asyncio.to_thread(run_inference, frame_resized)

                # Scale coordinates back if resized
                scale_x = w / frame_resized.shape[1]
                scale_y = h / frame_resized.shape[0]

                # Draw detections on the original frame
                # 1. Draw weapons (Red bounding boxes)
                weapon_count = 0
                if weapon_results and len(weapon_results[0].boxes) > 0:
                    for box in weapon_results[0].boxes:
                        conf = float(box.conf[0])
                        if conf > 0.40:
                            weapon_count += 1
                            x1, y1, x2, y2 = box.xyxy[0].tolist()
                            x1, x2 = int(x1 * scale_x), int(x2 * scale_x)
                            y1, y2 = int(y1 * scale_y), int(y2 * scale_y)
                            cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 0, 255), 3)
                            cv2.putText(frame, f"WEAPON: {conf:.2f}", (x1, y1 - 10),
                                        cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 255), 2)

                # 2. Draw persons (Green bounding boxes or Blue for staff)
                person_count = 0
                if people_results and len(people_results[0].boxes) > 0:
                    for box in people_results[0].boxes:
                        conf = float(box.conf[0])
                        if conf > 0.15:
                            person_count += 1
                            x1, y1, x2, y2 = box.xyxy[0].tolist()
                            x1, x2 = int(x1 * scale_x), int(x2 * scale_x)
                            y1, y2 = int(y1 * scale_y), int(y2 * scale_y)

                            # Check staff using hsv heuristic
                            from pipeline.detect import check_hsv_uniform
                            is_staff = check_hsv_uniform(frame, (x1, y1, x2, y2))
                            color = (255, 0, 0) if is_staff else (0, 255, 0) # Blue for staff, Green for visitor (BGR)
                            label = f"STAFF: {conf:.2f}" if is_staff else f"VISITOR: {conf:.2f}"

                            cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
                            cv2.putText(frame, label, (x1, y1 - 10),
                                        cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 2)

                # Draw stats overlay on top-left of frame
                cv2.rectangle(frame, (10, 10), (280, 80), (0, 0, 0), -1)
                cv2.putText(frame, f"Camera: {camera_id}", (20, 30),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
                cv2.putText(frame, f"People: {person_count} | Weapons: {weapon_count}", (20, 50),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
                cv2.putText(frame, f"Status: LIVE", (20, 70),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 0), 1)

                # Encode as JPEG
                success, buffer = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 60])
                if not success:
                    continue

                jpeg_bytes = buffer.tobytes()
                yield (b'--frame\r\n'
                       b'Content-Type: image/jpeg\r\n\r\n' + jpeg_bytes + b'\r\n')

                # Limit streaming fps to avoid high server load, e.g. ~10fps
                await asyncio.sleep(0.1)
            except Exception as e:
                logger.exception("Error occurred in stream generator loop")
                await asyncio.sleep(1.0)
    except asyncio.CancelledError:
        logger.info(f"Streaming cancelled for camera {camera_id}")
    finally:
        cap.release()

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/cameras", tags=["cameras"])

CONFIG_PATH = Path(__file__).resolve().parent.parent / "pipeline" / "pipeline_config.yaml"


async def sync_pipeline_config(db: AsyncSession) -> None:
    """Regenerate pipeline_config.yaml from the camera_registry table for hot reload."""
    try:
        # Ensure directory exists
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)

        stmt = select(CameraRegistry).where(CameraRegistry.is_active == True)
        rows = (await db.execute(stmt)).scalars().all()

        # Group by store
        stores: dict[str, list] = {}
        timezone_map = {}
        for cam in rows:
            timezone_map[cam.store_id] = cam.timezone
            stores.setdefault(cam.store_id, []).append({
                "camera_id":       cam.camera_id,
                "type":            cam.camera_type,
                "label":           cam.label or cam.camera_id,
                "video":           cam.video_source,
                "clip_start_time": cam.clip_start_time.isoformat() if cam.clip_start_time else None,
                "is_active":       cam.is_active,
                "is_paused":       cam.is_paused,
            })

        config = {
            "stores": [
                {
                    "store_id": sid,
                    "timezone": timezone_map[sid],
                    "cameras": cams
                }
                for sid, cams in stores.items()
            ]
        }

        with open(CONFIG_PATH, "w") as f:
            yaml.dump(config, f, default_flow_style=False, sort_keys=False)

        logger.info("Hot-reloaded pipeline_config.yaml with %d active cameras", len(rows))
    except Exception:
        logger.exception("Failed to sync pipeline config yaml")


@router.post(
    "",
    response_model=CameraOut,
    status_code=status.HTTP_201_CREATED,
    summary="Register a new camera",
)
async def register_camera(
    payload: CameraIn,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Register a new camera in the registry database."""
    # Check duplicate
    existing = await db.get(CameraRegistry, payload.camera_id)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Camera ID {payload.camera_id!r} is already registered.",
        )

    # Auto-detect source type if not explicitly provided
    src = payload.video_source.strip()
    source_type = payload.source_type.value if payload.source_type else None
    if not source_type:
        if src.startswith("rtsp://"):
            source_type = "rtsp"
        elif src.startswith("http://") or src.startswith("https://"):
            source_type = "http"
        elif src.isdigit():
            source_type = "webcam"
        else:
            source_type = "video_file"

    cam = CameraRegistry(
        camera_id=payload.camera_id,
        store_id=payload.store_id,
        camera_type=payload.camera_type.value,
        label=payload.label,
        video_source=payload.video_source,
        source_type=source_type,
        timezone=payload.timezone,
        clip_start_time=payload.clip_start_time,
        is_active=payload.is_active,
        is_paused=False,
        connection_status="unknown",
    )
    db.add(cam)
    await db.commit()
    await db.refresh(cam)

    # Sync config
    await sync_pipeline_config(db)

    await log_event(
        db,
        level="INFO",
        service="api",
        component="cameras",
        store_id=cam.store_id,
        camera_id=cam.camera_id,
        message=f"Registered new camera: {cam.camera_id} ({cam.camera_type})",
        metadata={
            "camera_type": cam.camera_type,
            "video_source": cam.video_source,
        },
    )

    return cam


@router.get(
    "",
    response_model=list[CameraOut],
    summary="List all cameras",
)
async def list_cameras(
    store_id: str | None = None,
    is_active: bool | None = None,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """List cameras registered, optionally filtering by store_id and active status."""
    stmt = select(CameraRegistry)
    if store_id:
        stmt = stmt.where(CameraRegistry.store_id == store_id)
    if is_active is not None:
        stmt = stmt.where(CameraRegistry.is_active == is_active)

    result = await db.execute(stmt)
    return result.scalars().all()


@router.get(
    "/{camera_id}",
    response_model=CameraOut,
    summary="Get single camera details",
)
async def get_camera(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Get single camera details by ID."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )
    return cam


@router.patch(
    "/{camera_id}",
    response_model=CameraOut,
    summary="Update camera settings",
)
async def update_camera(
    camera_id: str,
    payload: CameraUpdateIn,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Partially update camera settings."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    # Map update values
    update_data = payload.model_dump(exclude_unset=True)
    for key, val in update_data.items():
        setattr(cam, key, val)

    if "video_source" in update_data:
        # Detect source type and update it
        src = cam.video_source.strip()
        if src.startswith("rtsp://"):
            cam.source_type = "rtsp"
        elif src.startswith("http://") or src.startswith("https://"):
            cam.source_type = "http"
        elif src.isdigit():
            cam.source_type = "webcam"
        else:
            cam.source_type = "video_file"

    cam.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(cam)

    # Sync config
    await sync_pipeline_config(db)

    await log_event(
        db,
        level="INFO",
        service="api",
        component="cameras",
        store_id=cam.store_id,
        camera_id=cam.camera_id,
        message=f"Updated camera settings for {cam.camera_id}",
        metadata=update_data,
    )

    return cam


@router.delete(
    "/{camera_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    summary="Deactivate a camera (soft delete)",
)
async def deactivate_camera(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Deactivate a camera (soft delete — sets is_active=False)."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    cam.is_active = False
    cam.updated_at = datetime.now(timezone.utc)
    await db.commit()

    # Sync config
    await sync_pipeline_config(db)

    await log_event(
        db,
        level="INFO",
        service="api",
        component="cameras",
        store_id=cam.store_id,
        camera_id=cam.camera_id,
        message=f"Deactivated (soft deleted) camera: {cam.camera_id}",
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{camera_id}/pause",
    response_model=CameraOut,
    summary="Pause camera pipeline",
)
async def pause_camera(
    camera_id: str,
    reason_payload: dict[str, str] = Body(..., example={"reason": "Manual camera swap"}),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Pause video processing loop for this camera."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    reason = reason_payload.get("reason", "Manual pause requested via API")

    # Get latest processed frame
    latest_snapshot = await db.get(FrameSnapshotIndex, camera_id)
    pause_frame = latest_snapshot.frame_number if latest_snapshot else 0

    cam.is_paused = True
    cam.pause_frame = pause_frame
    cam.pause_reason = reason
    cam.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(cam)

    # Send command to Redis
    redis_client = await get_redis()
    control_key = f"pipeline:control:{camera_id}"
    await redis_client.setex(control_key, 3600, "PAUSE")  # expires in 1h

    await log_event(
        db,
        level="INFO",
        service="api",
        component="cameras",
        store_id=cam.store_id,
        camera_id=cam.camera_id,
        message=f"Sent PAUSE command to pipeline for camera {cam.camera_id} at frame {pause_frame}",
        metadata={"pause_frame": pause_frame, "reason": reason},
    )

    return cam


@router.post(
    "/{camera_id}/resume",
    response_model=CameraOut,
    summary="Resume camera pipeline",
)
async def resume_camera(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Resume video processing loop from paused state."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    pause_frame = cam.pause_frame

    cam.is_paused = False
    cam.pause_frame = None
    cam.pause_reason = None
    cam.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(cam)

    # Send command to Redis
    redis_client = await get_redis()
    control_key = f"pipeline:control:{camera_id}"
    await redis_client.setex(control_key, 3600, "RESUME")

    await log_event(
        db,
        level="INFO",
        service="api",
        component="cameras",
        store_id=cam.store_id,
        camera_id=cam.camera_id,
        message=f"Sent RESUME command to pipeline for camera {cam.camera_id} from frame {pause_frame}",
        metadata={"resume_frame_start": pause_frame},
    )

    return cam


@router.get(
    "/{camera_id}/snapshot",
    summary="Get latest frame snapshot JPEG",
)
async def get_camera_snapshot(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Retrieve latest cached JPEG frame from Redis."""
    # Look up redis_key from snapshot index
    snapshot_meta = await db.get(FrameSnapshotIndex, camera_id)
    if not snapshot_meta:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No snapshot metadata index found for camera {camera_id!r}.",
        )

    redis_client = await get_redis()
    jpeg_bytes = await redis_client.get(snapshot_meta.redis_key)
    if not jpeg_bytes:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No snapshot frame cache found in Redis for camera {camera_id!r}.",
        )

    return StreamingResponse(
        io.BytesIO(jpeg_bytes),
        media_type="image/jpeg",
        headers={
            "X-Frame-Number": str(snapshot_meta.frame_number),
            "X-Captured-At": snapshot_meta.captured_at.isoformat(),
            "X-Detection-Count": str(snapshot_meta.detection_count),
            "X-Camera-Id": camera_id,
        },
    )


@router.post(
    "/{camera_id}/test-connection",
    summary="Test connection to camera source",
)
async def test_camera_connection(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Opens video source via OpenCV and captures 1 frame to verify connection."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    cap_source = resolve_video_source(cam.video_source)

    # Open source in a separate thread to prevent blocking the async loop
    def open_and_read(src):
        c = cv2.VideoCapture(src)
        if not c.isOpened():
            return False, None
        ret, frame = c.read()
        c.release()
        return ret, frame

    loop = asyncio.get_event_loop()
    try:
        ret, frame = await loop.run_in_executor(None, open_and_read, cap_source)
    except Exception as e:
        logger.exception("Failed to run video capture connection test")
        ret, frame = False, None

    if not ret or frame is None:
        cam.connection_status = "disconnected"
        await db.commit()
        return {
            "success": False,
            "error": "Failed to connect or capture frame from video source.",
            "source_type": cam.source_type,
        }

    h, w = frame.shape[:2]
    cam.connection_status = "connected"
    cam.last_connected_at = datetime.now(timezone.utc)
    await db.commit()

    return {
        "success": True,
        "width": w,
        "height": h,
        "source_type": cam.source_type,
    }


@router.get(
    "/{camera_id}/stream",
    summary="Fetch live MJPEG video stream annotated with YOLO detections",
)
async def get_camera_stream(
    camera_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Stream camera frame-by-frame as MJPEG with bounding boxes drawn."""
    cam = await db.get(CameraRegistry, camera_id)
    if not cam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Camera with ID {camera_id!r} not found.",
        )

    return StreamingResponse(
        mjpeg_stream_generator(camera_id, cam.video_source),
        media_type="multipart/x-mixed-replace; boundary=frame",
    )
