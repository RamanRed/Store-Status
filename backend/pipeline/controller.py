"""
Pipeline control state machine — pause and resume video processing per camera.

Polls a Redis control key every POLL_INTERVAL_FRAMES frames.
Control commands: "PAUSE" | "RESUME" | "STOP"
"""
import asyncio
import logging
from enum import Enum

logger = logging.getLogger(__name__)

POLL_INTERVAL_FRAMES = 30          # check control key every 2 seconds at 15fps
CONTROL_KEY_TTL      = 3600        # control commands expire after 1 hour

class PipelineCommand(str, Enum):
    PAUSE  = "PAUSE"
    RESUME = "RESUME"
    STOP   = "STOP"


class CameraController:
    """
    Manages pause/resume state for a single camera pipeline worker.

    Usage in detect.py frame loop:
        controller = CameraController(camera_id, redis_client)
        while True:
            ret, frame = cap.read()
            if not ret:
                break

            # Check for control commands every N frames
            if frame_number % POLL_INTERVAL_FRAMES == 0:
                cmd = await controller.poll()
                if cmd == PipelineCommand.PAUSE:
                    await controller.wait_for_resume(cap, frame_number)
                elif cmd == PipelineCommand.STOP:
                    break
    """

    def __init__(self, camera_id: str, redis_client) -> None:
        self.camera_id  = camera_id
        self._redis     = redis_client
        self._state     = "RUNNING"
        self._ctrl_key  = f"pipeline:control:{camera_id}"

    async def poll(self) -> PipelineCommand | None:
        """Check Redis for a pending control command."""
        try:
            raw = await self._redis.get(self._ctrl_key)
            if raw is None:
                return None
            command = raw.decode() if isinstance(raw, bytes) else raw
            return PipelineCommand(command) if command in PipelineCommand._value2member_map_ else None
        except Exception:
            logger.warning("Failed to poll pipeline control from Redis")
            return None

    async def wait_for_resume(self, cap, pause_frame: int) -> None:
        """
        Block the camera worker until a RESUME command is received.

        Does NOT release the VideoCapture — the file position is preserved.
        When RESUME arrives, the cap continues from exactly where it paused.

        Args:
            cap: cv2.VideoCapture instance (keeps file position)
            pause_frame: Frame number when pause was triggered (for logging)
        """
        logger.info("Camera %s PAUSED at frame %d — waiting for RESUME", self.camera_id, pause_frame)
        self._state = "PAUSED"

        while True:
            await asyncio.sleep(2.0)  # poll every 2 seconds
            cmd = await self.poll()
            if cmd == PipelineCommand.RESUME:
                logger.info("Camera %s RESUMED from frame %d", self.camera_id, pause_frame)
                self._state = "RUNNING"
                # Clear the control key so it doesn't retrigger
                await self._redis.delete(self._ctrl_key)
                break
            elif cmd == PipelineCommand.STOP:
                logger.info("Camera %s STOPPED during pause", self.camera_id)
                self._state = "STOPPED"
                break

    async def acknowledge_command(self) -> None:
        """Clear the control key after processing a command."""
        try:
            await self._redis.delete(self._ctrl_key)
        except Exception:
            pass

    @property
    def state(self) -> str:
        return self._state
