from fastapi import APIRouter, UploadFile, File
import cv2
import numpy as np
import logging

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/predict", tags=["predict"])

# Lazy-load models (load once on first request)
_weapon_model = None
_people_model = None

def _get_models():
    global _weapon_model, _people_model
    if _weapon_model is None:
        import os
        from pathlib import Path
        from ultralytics import YOLO
        PROJECT_ROOT = Path(__file__).resolve().parent.parent
        if not (PROJECT_ROOT / "models").exists() and (PROJECT_ROOT.parent / "models").exists():
            PROJECT_ROOT = PROJECT_ROOT.parent
        weapon_path = os.getenv("WEAPON_MODEL_PATH", str(PROJECT_ROOT / "models" / "weapon" / "best.pt"))
        people_path = os.getenv("PEOPLE_MODEL_PATH", str(PROJECT_ROOT / "models" / "people" / "best.pt"))
        logger.info("Loading models for predict endpoint...")
        _weapon_model = YOLO(weapon_path)
        _people_model = YOLO(people_path)
        logger.info("Models loaded successfully")
    return _weapon_model, _people_model

@router.post("/frame")
async def predict_frame(frame: UploadFile = File(...)):
    """Run both YOLO models on an uploaded JPEG frame."""
    import torch
    contents = await frame.read()
    nparr = np.frombuffer(contents, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img is None:
        return {"error": "Could not decode image"}
    
    weapon_model, people_model = _get_models()
    
    with torch.no_grad():
        weapon_results = weapon_model(img, conf=0.40, verbose=False)
        people_results = people_model(img, classes=[0], conf=0.15, verbose=False)
    
    persons = []
    if people_results and len(people_results[0].boxes) > 0:
        for box in people_results[0].boxes:
            persons.append({
                "bbox": box.xyxy[0].tolist(),
                "confidence": round(float(box.conf[0]), 4),
                "is_staff": False,
            })
    
    weapons = []
    if weapon_results and len(weapon_results[0].boxes) > 0:
        for box in weapon_results[0].boxes:
            weapons.append({
                "bbox": box.xyxy[0].tolist(),
                "confidence": round(float(box.conf[0]), 4),
            })
    
    return {
        "persons": persons,
        "weapons": weapons,
        "frame_width": img.shape[1],
        "frame_height": img.shape[0],
    }
