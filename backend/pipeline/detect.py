"""
Main video processor — dual-model detection pipeline.

Track A: Weapon detection using custom-trained YOLO weights.
Track B: Person tracking using YOLO11s with ByteTrack for
         entry/exit counting, zone dwell, and staff detection.

Usage:
    python -m pipeline.detect single --video path/to/video.mp4 --store STORE_BLR_002 --camera CAM_01 --type entry
    python -m pipeline.detect multi --config pipeline/pipeline_config.yaml
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from queue import Queue
from typing import Any

import cv2
import numpy as np
import supervision as sv
import torch
from ultralytics import YOLO

from pipeline.emit import EventWriter, build_event
from pipeline.tracker import TrackerState
from app.schemas import EventType
from app.database import get_redis, AsyncSessionLocal
from app.snapshots import save_snapshot
from app.timezone_utils import frame_to_utc
from pipeline.controller import CameraController, PipelineCommand

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(name)s | %(levelname)s | %(message)s",
)
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if not (PROJECT_ROOT / "models").exists() and (PROJECT_ROOT.parent / "models").exists():
    PROJECT_ROOT = PROJECT_ROOT.parent
WEAPON_MODEL_PATH = os.getenv("WEAPON_MODEL_PATH", str(PROJECT_ROOT / "models" / "weapon" / "best.pt"))
PEOPLE_MODEL_PATH = os.getenv("PEOPLE_MODEL_PATH", "yolo11s.pt")  # auto-downloads from ultralytics hub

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

DATA_DIR = PROJECT_ROOT / "data"
LAYOUT_FILE = DATA_DIR / "store_layout.json"

WEAPON_CONF_THRESHOLD = float(os.getenv("WEAPON_CONF_THRESHOLD", "0.40"))
PEOPLE_CONF_THRESHOLD = float(os.getenv("PEOPLE_CONF_THRESHOLD", "0.15"))
DEFAULT_FPS = 15
CUDA_CACHE_CLEAR_INTERVAL = 150  # frames (every 10s at 15fps)
SNAPSHOT_INTERVAL_FRAMES = int(os.getenv("SNAPSHOT_INTERVAL_FRAMES", "30"))


# ---------------------------------------------------------------------------
# Staff Detection — HSV Uniform Heuristic
# ---------------------------------------------------------------------------

def check_hsv_uniform(frame: np.ndarray, bbox: tuple[int, int, int, int]) -> bool:
    """
    Detect staff by checking for dark uniform in upper body region.

    Crops the top 40% of the bounding box, converts to HSV, and checks
    if >55% of pixels are dark (low saturation + low value → black/navy).

    Args:
        frame: Full BGR frame.
        bbox: (x1, y1, x2, y2) bounding box coordinates.

    Returns:
        True if the person is likely staff, False otherwise.
    """
    x1, y1, x2, y2 = bbox
    h, w = frame.shape[:2]

    # Clamp bbox to frame dimensions
    x1, y1 = max(0, x1), max(0, y1)
    x2, y2 = min(w, x2), min(h, y2)

    body_height = y2 - y1
    if body_height <= 0 or (x2 - x1) <= 0:
        return False

    # Crop top 40% of bounding box (upper body)
    crop_y2 = y1 + int(body_height * 0.4)
    crop = frame[y1:crop_y2, x1:x2]

    if crop.size == 0:
        return False

    # Convert to HSV
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)

    # Check for dark uniform: low saturation + low value (black/navy)
    dark_mask = cv2.inRange(hsv, (0, 0, 0), (180, 80, 80))
    total_pixels = crop.shape[0] * crop.shape[1] * 255
    dark_ratio = dark_mask.sum() / total_pixels if total_pixels > 0 else 0.0

    return bool(dark_ratio > 0.55)  # >55% dark pixels = staff


# ---------------------------------------------------------------------------
# Store Layout Loader
# ---------------------------------------------------------------------------

def load_store_layout(layout_path: Path = LAYOUT_FILE) -> dict[str, Any]:
    """Load zone definitions from store_layout.json."""
    if not layout_path.exists():
        logger.warning("Store layout file not found at %s — using empty layout", layout_path)
        return {"zones": []}
    try:
        with open(layout_path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        logger.error("Failed to load store layout: %s", e)
        return {"zones": []}


# ---------------------------------------------------------------------------
# Weapon Alert Queue
# ---------------------------------------------------------------------------

_weapon_alert_queue: Queue[dict[str, Any]] = Queue()


def get_weapon_alerts() -> list[dict[str, Any]]:
    """Drain all pending weapon alerts from the queue."""
    alerts: list[dict[str, Any]] = []
    while not _weapon_alert_queue.empty():
        try:
            alerts.append(_weapon_alert_queue.get_nowait())
        except Exception:
            break
    return alerts


# ---------------------------------------------------------------------------
# Per-Camera Worker (Async-enabled)
# ---------------------------------------------------------------------------

async def process_camera(
    video_path: str,
    store_id: str,
    camera_id: str,
    camera_type: str,
    weapon_model: YOLO,
    people_model: YOLO,
    store_layout: dict[str, Any],
    event_writer: EventWriter,
    clip_start_time: datetime | None = None,
) -> dict[str, int]:
    """
    Process a single video file through dual-model detection pipeline.
    """
    video_path_str = str(video_path).strip()
    is_live = False
    if video_path_str.isdigit() or video_path_str.startswith("rtsp://") or video_path_str.startswith("http://") or video_path_str.startswith("https://"):
        is_live = True

    cap_source = int(video_path_str) if video_path_str.isdigit() else video_path_str
    cap = cv2.VideoCapture(cap_source)
    if not cap.isOpened():
        logger.error("Cannot open video: %s", video_path)
        return {"frames_processed": 0, "events_emitted": 0, "weapon_alerts": 0}

    fps = cap.get(cv2.CAP_PROP_FPS) or DEFAULT_FPS
    if clip_start_time is None:
        clip_start_time = datetime.now(timezone.utc)
    elif clip_start_time.tzinfo is None:
        clip_start_time = clip_start_time.replace(tzinfo=timezone.utc)

    # Initialize Redis connection and pipeline controller
    redis_client = await get_redis()
    controller = CameraController(camera_id, redis_client)

    # Initialize per-camera tracker
    tracker_state = TrackerState(
        store_id=store_id,
        camera_id=camera_id,
        camera_type=camera_type,
        store_layout=store_layout,
        event_writer=event_writer,
        redis_client=redis_client,
    )

    frame_number = 0
    total_events = 0
    weapon_alerts = 0

    logger.info(
        "Starting processing: video=%s store=%s camera=%s type=%s is_live=%s",
        video_path, store_id, camera_id, camera_type, is_live,
    )

    try:
        while True:
            # Poll controller command (every POLL_INTERVAL_FRAMES frames)
            if frame_number % 30 == 0:
                cmd = await controller.poll()
                if cmd == PipelineCommand.PAUSE:
                    await controller.wait_for_resume(cap, frame_number)
                elif cmd == PipelineCommand.STOP:
                    logger.info("STOP command received for camera %s", camera_id)
                    break

            ret, frame = cap.read()
            if not ret:
                if is_live:
                    logger.warning("Live connection lost for camera %s. Attempting to reconnect...", camera_id)
                    cap.release()
                    await asyncio.sleep(2.0)
                    cap = cv2.VideoCapture(cap_source)
                    if not cap.isOpened():
                        logger.error("Failed to reconnect to live source %s", video_path)
                    continue
                else:
                    break

            # Map naive frame count offsets to localized timestamp
            if is_live:
                frame_timestamp = datetime.now(timezone.utc)
            else:
                frame_timestamp = frame_to_utc(frame_number, fps, clip_start_time)
            frame_number += 1
            frame_height = frame.shape[0]

            with torch.no_grad():
                # Track A: Weapon detection
                weapon_results = weapon_model(
                    frame, conf=WEAPON_CONF_THRESHOLD, verbose=False
                )

                # Track B: Person detection (class 0 = person)
                people_results = people_model(
                    frame, classes=[0], conf=PEOPLE_CONF_THRESHOLD, verbose=False
                )

            # -- Track A: Process weapon detections --
            if weapon_results and len(weapon_results[0].boxes) > 0:
                for box in weapon_results[0].boxes:
                    conf = float(box.conf[0])
                    if conf > WEAPON_CONF_THRESHOLD:
                        alert = {
                            "type": "CRITICAL_ALERT",
                            "alert_type": "WEAPON_DETECTED",
                            "store_id": store_id,
                            "camera_id": camera_id,
                            "timestamp": frame_timestamp.isoformat(),
                            "confidence": round(conf, 4),
                            "bbox": box.xyxy[0].tolist(),
                            "frame_number": frame_number,
                        }
                        _weapon_alert_queue.put(alert)
                        
                        # Best-effort POST to alerts API
                        try:
                            import httpx
                            import os
                            api_url = os.getenv("API_BASE_URL", "http://api:8000/api/v1")
                            with httpx.Client(timeout=3.0) as client:
                                client.post(f"{api_url}/alerts", json=alert)
                        except Exception as e:
                            logger.error(f"Failed to post weapon alert: {e}")
                        
                        weapon_alerts += 1
                        logger.warning(
                            "🚨 WEAPON DETECTED: store=%s camera=%s conf=%.2f frame=%d",
                            store_id, camera_id, conf, frame_number,
                        )

            # -- Track B: Person tracking --
            tracked = []
            if people_results and len(people_results[0].boxes) > 0:
                detections = sv.Detections.from_ultralytics(people_results[0])

                # Classify staff for each detection
                if len(detections) > 0:
                    staff_flags = np.array([
                        check_hsv_uniform(
                            frame,
                            tuple(int(v) for v in detections.xyxy[i]),
                        )
                        for i in range(len(detections))
                    ])
                    detections.data = detections.data or {}
                    detections.data["is_staff"] = staff_flags

                events = await tracker_state.update(
                    detections, frame, frame_timestamp, frame_height
                )
                total_events += len(events)

                # Fetch active tracked individuals without calling update_with_detections again
                tracked = tracker_state.last_tracked

            # Periodic cache frame snapshots to Redis (every N frames)
            if frame_number % SNAPSHOT_INTERVAL_FRAMES == 0:
                async with AsyncSessionLocal() as session:
                    await save_snapshot(
                        redis=redis_client,
                        db=session,
                        camera_id=camera_id,
                        store_id=store_id,
                        frame=frame,
                        frame_number=frame_number,
                        captured_at=frame_timestamp,
                        detection_count=len(tracked),
                    )

            # Periodic CUDA cache clear
            if (
                frame_number % CUDA_CACHE_CLEAR_INTERVAL == 0
                and torch.cuda.is_available()
            ):
                torch.cuda.empty_cache()

            # Progress logging every 5 seconds
            if frame_number % (int(fps) * 5) == 0:
                logger.info(
                    "Progress: %s frame=%d events=%d weapon_alerts=%d",
                    camera_id, frame_number, total_events, weapon_alerts,
                )

    except KeyboardInterrupt:
        logger.info("Processing interrupted by user")
    finally:
        cap.release()

    # Flush remaining events
    event_writer.flush()

    stats = {
        "frames_processed": frame_number,
        "events_emitted": total_events,
        "weapon_alerts": weapon_alerts,
    }
    logger.info(
        "Completed: %s — %d frames, %d events, %d weapon alerts",
        camera_id, frame_number, total_events, weapon_alerts,
    )
    return stats


# ---------------------------------------------------------------------------
# Multi-Camera Orchestrator
# ---------------------------------------------------------------------------

async def process_all_cameras(config: dict[str, Any]) -> dict[str, Any]:
    """
    Process all cameras defined in config concurrently using asyncio.gather.
    """
    # Load models once
    logger.info("Loading weapon model from %s", WEAPON_MODEL_PATH)
    weapon_model = YOLO(WEAPON_MODEL_PATH)

    logger.info("Loading people model: %s", PEOPLE_MODEL_PATH)
    people_model = YOLO(PEOPLE_MODEL_PATH)

    # Enable cuDNN benchmark if CUDA available
    if torch.cuda.is_available():
        torch.backends.cudnn.benchmark = True
        logger.info("CUDA available — using GPU acceleration")
    else:
        logger.info("CUDA not available — using CPU")

    store_layout = load_store_layout()

    results: dict[str, dict[str, int]] = {}
    tasks = []

    stores = config.get("stores", [])
    for store_cfg in stores:
        store_id = store_cfg["store_id"]
        cameras = store_cfg.get("cameras", [])
        for cam_cfg in cameras:
            # Check if active
            if not cam_cfg.get("is_active", True):
                logger.info("Skipping inactive camera %s", cam_cfg["camera_id"])
                continue

            cam_id = cam_cfg["camera_id"]
            cam_type = cam_cfg["type"]
            video = cam_cfg["video"]
            clip_start_str = cam_cfg.get("clip_start_time")
            clip_start = (
                datetime.fromisoformat(clip_start_str)
                if clip_start_str
                else datetime.now(timezone.utc)
            )

            writer = EventWriter()

            async def run_async_task(
                _vid: str = video,
                _sid: str = store_id,
                _cid: str = cam_id,
                _ctype: str = cam_type,
                _writer: EventWriter = writer,
                _clip_start: datetime = clip_start,
            ) -> None:
                stats = await process_camera(
                    video_path=_vid,
                    store_id=_sid,
                    camera_id=_cid,
                    camera_type=_ctype,
                    weapon_model=weapon_model,
                    people_model=people_model,
                    store_layout=store_layout,
                    event_writer=_writer,
                    clip_start_time=_clip_start,
                )
                results[_cid] = stats

            tasks.append(run_async_task())

    if tasks:
        await asyncio.gather(*tasks)

    total_frames = sum(r["frames_processed"] for r in results.values())
    total_events = sum(r["events_emitted"] for r in results.values())
    total_alerts = sum(r["weapon_alerts"] for r in results.values())

    logger.info(
        "All cameras done: %d frames, %d events, %d weapon alerts",
        total_frames, total_events, total_alerts,
    )

    return {
        "cameras": results,
        "totals": {
            "frames_processed": total_frames,
            "events_emitted": total_events,
            "weapon_alerts": total_alerts,
        },
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main() -> None:
    """CLI entry point for the detection pipeline."""
    parser = argparse.ArgumentParser(
        description="Purplle Store Intelligence — CV Detection Pipeline",
    )
    subparsers = parser.add_subparsers(dest="command")

    # Single camera mode
    single = subparsers.add_parser("single", help="Process a single video")
    single.add_argument("--video", required=True, help="Path to video file")
    single.add_argument("--store", required=True, help="Store ID")
    single.add_argument("--camera", required=True, help="Camera ID")
    single.add_argument(
        "--type",
        required=True,
        choices=["entry", "floor", "billing"],
        help="Camera type",
    )
    single.add_argument("--start-time", help="Clip start time (ISO-8601)")

    # Multi-camera mode
    multi = subparsers.add_parser("multi", help="Process all cameras from config")
    multi.add_argument("--config", required=True, help="Path to config YAML/JSON")

    args = parser.parse_args()

    if args.command == "single":
        clip_start = (
            datetime.fromisoformat(args.start_time)
            if args.start_time
            else datetime.now(timezone.utc)
        )

        weapon_model = YOLO(WEAPON_MODEL_PATH)
        people_model = YOLO(PEOPLE_MODEL_PATH)
        if torch.cuda.is_available():
            torch.backends.cudnn.benchmark = True

        store_layout = load_store_layout()
        writer = EventWriter()

        async def run_single():
            with writer:
                stats = await process_camera(
                    video_path=args.video,
                    store_id=args.store,
                    camera_id=args.camera,
                    camera_type=args.type,
                    weapon_model=weapon_model,
                    people_model=people_model,
                    store_layout=store_layout,
                    event_writer=writer,
                    clip_start_time=clip_start,
                )
            print(json.dumps(stats, indent=2))

        asyncio.run(run_single())

    elif args.command == "multi":
        config_path = Path(args.config)
        with open(config_path, "r", encoding="utf-8") as f:
            if config_path.suffix in (".yaml", ".yml"):
                import yaml
                config = yaml.safe_load(f)
            else:
                config = json.load(f)

        results = asyncio.run(process_all_cameras(config))
        print(json.dumps(results, indent=2))

    else:
        parser.print_help()
        sys.exit(1)


if __name__ == "__main__":
    main()
