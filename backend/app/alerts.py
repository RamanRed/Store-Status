from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
import uuid
from datetime import datetime, timezone
import json
from typing import List, Optional

from app.database import get_redis

router = APIRouter(prefix="/alerts", tags=["alerts"])

class WeaponAlertIn(BaseModel):
    alert_type: str = "WEAPON_DETECTED"
    store_id: str
    camera_id: str
    timestamp: str
    confidence: float
    frame_number: int
    bbox: list[float]

class WeaponAlertOut(WeaponAlertIn):
    id: str
    received_at: str

@router.get("", response_model=List[WeaponAlertOut])
async def get_alerts(limit: int = 100):
    """Get recent weapon alerts."""
    redis = await get_redis()
    raw_alerts = await redis.lrange("weapon_alerts", 0, limit - 1)
    alerts = []
    for raw in raw_alerts:
        try:
            alerts.append(json.loads(raw))
        except Exception:
            pass
    return alerts

@router.post("", response_model=WeaponAlertOut, status_code=status.HTTP_201_CREATED)
async def create_alert(alert_in: WeaponAlertIn):
    """Create a new weapon alert."""
    redis = await get_redis()
    alert_out = WeaponAlertOut(
        **alert_in.model_dump(),
        id=str(uuid.uuid4()),
        received_at=datetime.now(timezone.utc).isoformat()
    )
    # LTRIM to keep only latest 1000
    await redis.lpush("weapon_alerts", json.dumps(alert_out.model_dump()))
    await redis.ltrim("weapon_alerts", 0, 999)
    return alert_out

@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def clear_alerts():
    """Clear all weapon alerts."""
    redis = await get_redis()
    await redis.delete("weapon_alerts")
    return None
