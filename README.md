# Purplle Store Intelligence OS 🛡️🛍️
### Unified Real-Time Store Operations, Security & Retail Analytics Platform

> **Purplle Tech Challenge 2026 — Round 2 Submission**  
> **Built by:** Raman  
> **Submission Date:** 2026-06-02  
> **Pre-built Docker Hub Images:**  
> - Frontend Dashboard: [ramanred/purplle-dashboard](https://hub.docker.com/r/ramanred/purplle-dashboard)  
> - API & Pipeline Server: [ramanred/purplle-store-api](https://hub.docker.com/r/ramanred/purplle-store-api)  
>
> **Model Weights Download (Google Drive):** [Google Drive Link](https://drive.google.com/drive/folders/1Y8CmNtpOCO0LyWqLNOR2l2r6scMj3hpL?usp=sharing)

---

## 📋 Hackathon Submission Compliance Checklist

This project is fully compliant with the Purplle Tech Challenge requirements:
*   [x] **Git Repository Structure:** Matches the recommended layout (`backend/app`, `backend/pipeline`, `backend/tests`, `docs/DESIGN.md`, `docs/CHOICES.md`).
*   [x] **Acceptance Gate 1 (Runs):** Deploys everything via single-command `docker compose up`.
*   [x] **Acceptance Gate 2 (Produces Events):** The pipeline runs against CCTV clips and outputs structured visitor events to the REST API.
*   [x] **Acceptance Gate 3 (Ingests):** Endpoint `POST /api/v1/events/ingest` validates, deduplicates, and accepts events without 5xx responses.
*   [x] **Acceptance Gate 4 (Responds):** `GET /stores/STORE_BLR_002/metrics` returns a valid JSON response containing unique visitor conversion rate, queue depth, etc.
*   [x] **Acceptance Gate 5 (Documents):** Both [DESIGN.md](docs/DESIGN.md) and [CHOICES.md](docs/CHOICES.md) are present, highly detailed, and non-trivial (>250 words each).
*   [x] **Production Readiness:** Structured logging, idempotency via database savepoints, graceful degradation (503 on database unavailability), and 100% passing tests (coverage > 70%).
*   [x] **Git Hygiene:** Large video files and model weights (`*.pt`, `*.joblib`, `*.mp4`) are fully excluded via `.gitignore` to prevent repository bloat, while maintaining `.gitkeep` for directory structure.

---

## 🛠️ Step-by-Step Setup & Run Instructions

### 1. Prerequisites & Assets Download (Required)

Because CCTV footage and PyTorch model weight files are too large for GitHub, they are ignored in git. Follow these quick steps to set them up:

1.  **Download the Model Weights** from the [Google Drive Folder](https://drive.google.com/drive/folders/1Y8CmNtpOCO0LyWqLNOR2l2r6scMj3hpL?usp=sharing).
2.  Place the downloaded weights in the local directory structure:
    *   `models/people/best.pt` (and `last.pt` if downloaded)
    *   `models/weapon/best.pt` (and `last.pt` if downloaded)
    *   `models/audio/gunshot_classifier.joblib`
    *   `models/audio/label_encoder.joblib`
3.  **Place the CCTV footage clips** (`CAM_1.mp4` to `CAM_5.mp4`) inside the root `data/` folder. Ensure the names match the underscore format (e.g., `CAM_1.mp4` rather than `CAM 1.mp4`).

---

### 2. Run via Docker Compose (Recommended & Fastest)

Ensure **Docker Desktop** is running. Running via Docker Compose automatically pulls pre-built images from Docker Hub, requiring zero local compilation or library installations.

```bash
# 1. Clone the repository and navigate to root directory
git clone (https://github.com/RamanRed/Store-Status.git) && cd store-intelligence

# 2. Copy the environment configuration
cp .env.example .env

# 3. Pull pre-built images and start all services (Postgres, Redis, API, Pipeline, Dashboard)
docker compose up -d

# 4. Verify that the API is up and healthy
curl http://localhost:8000/api/v1/health

# 5. Open the live dashboard in your browser
# (Windows: start, Mac: open)
start http://localhost:3000
```

*Note: If you wish to build the Docker images locally from source instead of pulling pre-built ones, run `docker compose up --build -d`.*

---

### 3. Run Locally (Without Docker)

#### Local Prerequisites
*   Python 3.11 or 3.12
*   Node.js 20+
*   PostgreSQL running on `localhost:5432` (or change `DATABASE_URL` in `.env` to a local SQLite database e.g., `sqlite+aiosqlite:///./data/store_intelligence.db` for zero-install setup)
*   Redis running on `localhost:6379` (or `6380`)

#### Setup Steps

1.  **Backend API Server:**
    ```bash
    cd backend
    python -m venv venv
    # On Windows:
    .\venv\Scripts\activate
    # On Mac/Linux:
    source venv/bin/activate

    pip install -r requirements.txt
    uvicorn app.main:app --reload --port 8000
    ```

2.  **Run the CV Inference Pipeline:**
    ```bash
    # In a separate terminal (with backend virtualenv active):
    cd backend
    python -m pipeline.detect multi --config pipeline/pipeline_config.yaml
    ```

3.  **Frontend Dashboard:**
    ```bash
    # In a separate terminal:
    cd frontend
    npm install --legacy-peer-deps
    npm run dev
    # Dashboard will be available at http://localhost:3000
    ```

---

## 🏗️ System Architecture

```
[ Raw CCTV Clips / RTSP / Webcam ]
              │
              ▼
 ┌──────────────────────────────┐
 │  pipeline/detect.py          │  ← Dual-Model YOLO Inference
 │  YOLO11s (people) +          │    ByteTrack tracking
 │  Custom YOLO (weapons)       │    HSV staff detection
 └───────────┬──────────────────┘
             │ JSON events (POST)    JPEG frames (Redis setex)
             ▼                       ▼
 ┌─────────────────┐       ┌──────────────────┐
 │  FastAPI API    │──────►│  Redis Cache      │
 └────────┬────────┘       └──────────────────┘
          │
          ▼
 ┌─────────────────┐
 │   PostgreSQL    │  ← Events, POS, Camera Registry, Logs
 └────────┬────────┘
          │
          ▼
 ┌─────────────────┐
 │ Next.js Dashboard│  ← Live metrics, heatmaps, threat alerts
 └─────────────────┘
```

### Key Design Decisions
See [`docs/DESIGN.md`](docs/DESIGN.md) and [`docs/CHOICES.md`](docs/CHOICES.md) for full architecture rationale, Re-ID logic, and AI-assisted decision log.

---

## 📡 API Reference

Interactive Swagger docs: `http://localhost:8000/docs`

| Endpoint | Method | Description |
|---|---|---|
| `/api/v1/health` | GET | Feed freshness, STALE_FEED warning, total event count |
| `/api/v1/events/ingest` | POST | Batch ingest (≤500 events), idempotent by event_id |
| `/api/v1/stores/{id}/metrics` | GET | Unique visitors, conversion rate, dwell, queue depth |
| `/api/v1/stores/{id}/funnel` | GET | 4-stage funnel with drop-off % |
| `/api/v1/stores/{id}/heatmap` | GET | Normalized zone visit frequency + dwell (0–100) |
| `/api/v1/stores/{id}/anomalies` | GET | Queue spike, conversion drop, dead zone (INFO/WARN/CRITICAL) |
| `/api/v1/cameras` | GET | Camera registry |
| `/api/v1/cameras/{id}/snapshot` | GET | Latest annotated frame (from Redis) |
| `/api/v1/cameras/{id}/stream` | GET | Live MJPEG stream with bounding box overlays |
| `/api/v1/alerts` | GET/POST | Weapon detection alert log |

---

## 🧪 Running Tests

A test suite containing 49 test cases verifies compliance across the detection pipeline, event schema validation, metrics, anomalies, and edge cases.

```bash
cd backend
pip install -r requirements.txt
pytest tests/ -v --cov=app --cov=pipeline --cov-report=term-missing
```

| Test file | What it covers |
|---|---|
| `tests/test_pipeline.py` | Event schema compliance, staff detection HSV, group entry, re-entry, edge cases |
| `tests/test_metrics.py` | Metrics/heatmap/health/ingest endpoints, zero-traffic, staff exclusion, idempotency |
| `tests/test_anomalies.py` | Anomaly schema, dead zone, queue spike, empty store handling |

---

## 🐳 Docker Services

| Service | Port | Description |
|---|---|---|
| `postgres` | 5432 | Primary Database (events, POS, camera registry, logs) |
| `redis` | 6380 | Frame snapshot cache + pipeline state |
| `api` | 8000 | FastAPI REST API |
| `pipeline` | — | CV detection workers (no exposed port) |
| `dashboard` | 3000 | Next.js operations dashboard |

---

## 🔧 Troubleshooting

**Empty charts or zero metrics?**
```bash
docker compose ps          # check all services are running
curl http://localhost:8000/api/v1/health   # check feed freshness
docker compose logs pipeline --tail=50    # check pipeline worker output
```

**Pipeline container exits immediately?**  
Verify video files exist in `data/` on the host and the `pipeline_config.yaml` paths match.

**Redis snapshots not loading in dashboard?**  
```bash
docker compose logs redis   # check Redis is healthy
docker compose restart api  # restart API to reconnect Redis pool
```

**GPU acceleration (optional)**  
Add to `pipeline` and `api` services in `docker-compose.yml`:
```yaml
deploy:
  resources:
    reservations:
      devices:
        - driver: nvidia
          count: 1
          capabilities: [gpu]
```
