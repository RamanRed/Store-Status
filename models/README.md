# Model Weights

This directory holds the YOLO model weights used by the detection pipeline.
The `.pt` files are **not committed** to git (too large). Place them here before running.

## Required Files

| Path | Model | Purpose |
|---|---|---|
| `models/people/best.pt` | YOLOv11s (person class) | Visitor detection & tracking |
| `models/weapon/best.pt` | Custom YOLO (weapon classes) | Threat detection |

## Download

### Option A — Use the provided weights (challenge submission)
The weights are shared via the submission archive. Copy them into the correct directories:
```bash
cp /path/to/provided/people_best.pt  models/people/best.pt
cp /path/to/provided/weapon_best.pt  models/weapon/best.pt
```

### Option B — Use public YOLOv8s as a fallback (people detection only)
If you don't have the custom weights, the pipeline degrades gracefully —
people detection still works with standard YOLOv8s weights:
```bash
pip install ultralytics
python - <<'EOF'
from ultralytics import YOLO
import shutil, pathlib
m = YOLO("yolov8s.pt")   # downloads automatically on first run
pathlib.Path("models/people").mkdir(parents=True, exist_ok=True)
shutil.copy(m.ckpt_path, "models/people/best.pt")
print("Done — models/people/best.pt ready")
EOF
```
Weapon detection will be disabled until `models/weapon/best.pt` is provided.
The API and dashboard will still start; weapon alert endpoints will return empty lists.

## Directory Structure
```
models/
├── people/
│   ├── best.pt      <- place here
│   └── .gitkeep
├── weapon/
│   ├── best.pt      <- place here
│   └── .gitkeep
└── README.md
```
