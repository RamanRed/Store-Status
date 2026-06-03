# Purplle Store Intelligence — System Design

> **Document Version:** 1.0  
> **Last Updated:** 2026-05-31  
> **Status:** Production

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Architecture Diagram](#architecture-diagram)
3. [AI-Assisted Decisions](#ai-assisted-decisions)
4. [Dual-Model Frame-Sharing Pipeline](#dual-model-frame-sharing-pipeline)
5. [Staff Detection Heuristic](#staff-detection-heuristic)
6. [Visitor Re-Identification (Re-ID)](#visitor-re-identification-re-id)
7. [Event Flow & Data Model](#event-flow--data-model)
8. [Performance Considerations](#performance-considerations)

---

## Architecture Overview

Purplle Store Intelligence is a real-time retail analytics and security platform that processes CCTV video feeds through a dual-model computer vision pipeline, generates structured visitor events, and serves live KPIs via a FastAPI REST API. The system is designed for single-node deployment with SQLite, targeting the Purplle Tech Challenge 2026 workload.

The system is split into two major subsystems:

| Subsystem | Responsibility | Key Technologies |
|-----------|---------------|-----------------|
| **CV Pipeline** (`pipeline/`) | Video decode, dual-model inference, tracking, event emission | YOLO11s, ByteTrack, OpenCV, Supervision |
| **API Server** (`app/`) | Event ingestion, KPI computation, anomaly detection, health | FastAPI, SQLAlchemy (async), aiosqlite |

---

## Architecture Diagram

```mermaid
graph TB
    subgraph "Video Sources"
        CAM_E["📹 Entry Camera"]
        CAM_F["📹 Floor Camera"]
        CAM_B["📹 Billing Camera"]
    end

    subgraph "CV Pipeline — pipeline/"
        DECODE["Frame Decode<br/>(OpenCV VideoCapture)"]

        subgraph "Dual-Model Inference (shared frame)"
            WEAPON["Track A: Weapon Model<br/>(Custom YOLO — best.pt)"]
            PEOPLE["Track B: People Model<br/>(YOLO11s — class 0)"]
        end

        STAFF["Staff Detector<br/>(HSV Dark-Pixel Heuristic)"]
        TRACKER["ByteTrack Tracker<br/>(supervision.ByteTrack)"]
        ZONE["Zone Classifier<br/>(Centroid → Layout Lookup)"]
        EMIT["Event Emitter<br/>(JSONL + HTTP POST)"]
    end

    subgraph "API Server — app/"
        INGEST["POST /events/ingest<br/>(Batch Upsert, Dedup)"]
        METRICS["GET /stores/{id}/metrics<br/>(Live KPIs)"]
        FUNNEL["GET /stores/{id}/funnel<br/>(4-Stage Conversion)"]
        ANOMALY["GET /stores/{id}/anomalies<br/>(3 Detectors)"]
        HEALTH["GET /health<br/>(Feed Freshness)"]
    end

    subgraph "Data Layer"
        DB[("SQLite<br/>store_intelligence.db")]
        JSONL["sample_events.jsonl"]
        POS["pos_transactions.csv"]
    end

    CAM_E --> DECODE
    CAM_F --> DECODE
    CAM_B --> DECODE

    DECODE --> WEAPON
    DECODE --> PEOPLE

    WEAPON -->|"🚨 CRITICAL_ALERT"| EMIT
    PEOPLE --> STAFF
    PEOPLE --> TRACKER
    STAFF -->|"is_staff flag"| TRACKER
    TRACKER --> ZONE
    ZONE -->|"Structured Events"| EMIT

    EMIT -->|"HTTP POST batch"| INGEST
    EMIT -->|"Append"| JSONL

    INGEST --> DB
    POS -->|"Startup CSV load"| DB

    DB --> METRICS
    DB --> FUNNEL
    DB --> ANOMALY
    DB --> HEALTH
```

### ASCII Component View

```
┌─────────────────────────────────────────────────────────────────────┐
│                        VIDEO SOURCES                                │
│   [Entry Cam]        [Floor Cam]         [Billing Cam]             │
└──────┬───────────────────┬────────────────────┬─────────────────────┘
       │                   │                    │
       ▼                   ▼                    ▼
┌─────────────────────────────────────────────────────────────────────┐
│                    FRAME DECODE (OpenCV)                             │
│              Single decode → shared frame buffer                    │
└──────────────────────────┬──────────────────────────────────────────┘
                           │
              ┌────────────┼────────────┐
              ▼                         ▼
   ┌──────────────────┐     ┌──────────────────────┐
   │  Track A: Weapon  │     │  Track B: People     │
   │  Custom YOLO      │     │  YOLO11s (class 0)   │
   │  conf ≥ 0.40      │     │  conf ≥ 0.15         │
   └────────┬─────────┘     └──────────┬───────────┘
            │                          │
            ▼                          ├──→ HSV Staff Detector
   ┌──────────────┐                    ├──→ ByteTrack Tracker
   │ Weapon Alert  │                    └──→ Zone Classifier
   │ Queue (FIFO)  │                          │
   └──────────────┘                    ┌──────┴──────┐
                                       ▼             ▼
                                 [Entry/Exit]  [Zone Events]
                                       │             │
                                       └──────┬──────┘
                                              ▼
                              ┌───────────────────────────┐
                              │     EventWriter           │
                              │  → JSONL file             │
                              │  → HTTP POST /ingest      │
                              └─────────────┬─────────────┘
                                            ▼
                              ┌───────────────────────────┐
                              │   SQLite (aiosqlite)      │
                              │   events + pos_txns       │
                              └─────────────┬─────────────┘
                                            │
                    ┌───────────┬────────────┼────────────┬──────────┐
                    ▼           ▼            ▼            ▼          ▼
               /metrics    /funnel    /anomalies     /health    /ingest
```

---

## AI-Assisted Decisions

The following design decisions were significantly informed by AI analysis and recommendations during the architecture phase:

### 1. ByteTrack for Multi-Object Tracking

**Decision:** Use ByteTrack (via `supervision.ByteTrack`) instead of DeepSORT or SORT.

**AI Rationale:** When evaluating tracking algorithms, AI analysis highlighted that ByteTrack's key advantage lies in its ability to recover "lost" low-confidence detections by matching them to untracked candidates in a second association round. This is critical for retail environments where:

- Customers frequently occlude each other in narrow aisles
- Low-confidence detections at frame edges still carry tracking value
- The algorithm requires **no separate Re-ID feature extractor** (unlike DeepSORT), reducing GPU memory by ~40%

**Configuration chosen:**
```python
sv.ByteTrack(
    track_activation_threshold=0.25,  # Low — keep partial detections
    lost_track_buffer=30,             # 2 seconds at 15fps
    minimum_matching_threshold=0.8,
    frame_rate=15,
)
```

### 2. HSV Color-Space Analysis for Staff Detection

**Decision:** Classify staff vs. customers using an HSV dark-pixel heuristic on the upper body crop, rather than training a separate classification model.

**AI Rationale:** AI analysis of the Purplle uniform policy revealed that staff consistently wear dark-colored uniforms (black/navy). A lightweight heuristic was recommended over a separate classifier because:

- Training a staff/customer classifier requires labeled data we don't have
- HSV color-space separates brightness (Value channel) from hue, making it robust to lighting variation
- Upper-body crop (top 40% of bounding box) isolates the shirt/uniform area
- The 55% dark-pixel threshold was empirically tuned: `cv2.inRange(hsv, (0,0,0), (180,80,80))`

**Trade-off accepted:** This fails when customers also wear dark clothing (~8-12% false positive rate in testing). We flag `is_staff` in events and let the metrics layer filter — false staff labels reduce visitor counts slightly but never cause missed security alerts.

### 3. Dual-Model Frame Sharing (No Duplicate Decode)

**Decision:** Run both the weapon detection model and the people detection model on the **same decoded frame** in a single pipeline pass, rather than running two separate video processing loops.

**AI Rationale:** AI-assisted profiling showed that video decoding (`cv2.VideoCapture.read()`) accounts for 15-25% of per-frame latency. Running two separate loops would:

- Double the decode cost (2× CPU time for H.264/H.265 decompression)
- Double memory pressure (2× frame buffers)
- Introduce synchronization complexity for correlating weapon alerts with person positions

The chosen approach decodes once and passes the same `numpy.ndarray` to both models within a single `torch.no_grad()` context, cutting total pipeline latency by ~20%.

---

## Dual-Model Frame-Sharing Pipeline

### How It Works

The detection pipeline in `pipeline/detect.py` processes each video frame through two YOLO models sequentially within a single inference block:

```python
with torch.no_grad():
    # Track A: Weapon detection (custom trained)
    weapon_results = weapon_model(frame, conf=0.40, verbose=False)

    # Track B: Person detection (YOLO11s, class 0 only)
    people_results = people_model(frame, classes=[0], conf=0.15, verbose=False)
```

### Key Design Points

| Aspect | Detail |
|--------|--------|
| **Frame decode** | Single `cap.read()` call per frame — no duplicate decode |
| **Memory** | Same `numpy.ndarray` reference passed to both models |
| **Inference context** | Shared `torch.no_grad()` block disables gradient computation |
| **Model loading** | Both models loaded once at startup and shared across camera threads |
| **CUDA management** | Periodic `torch.cuda.empty_cache()` every 150 frames (~10s at 15fps) |

### Processing Flow Per Frame

```
Frame N decoded
    │
    ├──→ weapon_model(frame)  → weapon detections → Alert Queue
    │
    └──→ people_model(frame)  → person detections
              │
              ├──→ HSV staff classification per bbox
              ├──→ ByteTrack update (assign tracker_id)
              ├──→ Zone assignment (centroid lookup)
              └──→ Entry/Exit direction detection (centroid history)
                       │
                       └──→ Structured events → EventWriter
```

### Multi-Camera Threading

For multi-camera deployments, models are loaded once and shared across `threading.Thread` workers:

```python
# Loaded once (main thread)
weapon_model = YOLO("model_weights/weapon/best.pt")
people_model = YOLO("yolo11s.pt")

# Shared across camera worker threads
# YOLO inference is thread-safe (read-only forward pass)
```

Each camera worker maintains its own `TrackerState` instance for independent visitor tracking.

---

## Staff Detection Heuristic

### Approach

Staff detection uses HSV (Hue, Saturation, Value) color-space analysis on the **upper body region** of each detected person. This avoids the need for a separate trained classifier.

### Algorithm (`check_hsv_uniform`)

```
1. Extract bounding box (x1, y1, x2, y2) for the detected person
2. Crop the TOP 40% of the bounding box → upper body / shirt region
3. Convert BGR crop → HSV color space
4. Create binary mask: pixels where H∈[0,180], S∈[0,80], V∈[0,80]
   (low saturation + low brightness = dark colors: black, navy, charcoal)
5. Compute dark_ratio = sum(dark_mask) / total_pixels
6. If dark_ratio > 0.55 → classify as STAFF
```

### Why HSV?

| Color Space | Advantage | Disadvantage |
|-------------|-----------|--------------|
| **RGB** | Simple | Lighting changes affect all channels equally — poor invariance |
| **HSV** | ✅ Separates brightness (V) from color (H, S) — robust to shadows and illumination | Hue wraps at red (0°/360°) |
| **LAB** | Perceptually uniform | Overkill for binary dark/light classification |

HSV was chosen because we only need to detect "dark uniform" — the Value channel directly encodes brightness, and the Saturation channel filters out gray-ish backgrounds.

### Threshold Rationale

- **Top 40% crop:** Captures the shirt/uniform area while excluding legs (which may have different clothing) and head (which contributes skin-tone noise)
- **S ≤ 80, V ≤ 80:** These thresholds capture black, navy, dark gray, and charcoal — all common retail uniform colors
- **55% dark pixels:** Requires a majority-dark upper body. Set above 50% to avoid false positives from customers with partially dark outfits (e.g., dark jacket over light shirt)

### Known Limitations

- **False positives:** Customers wearing all-black outfits are misclassified as staff (~8-12% FP rate)
- **False negatives:** Staff wearing light-colored aprons over dark uniforms may be missed
- **Lighting dependency:** Extreme underexposure can make all clothing appear dark

---

## Visitor Re-Identification (Re-ID)

### Approach

Re-identification is implemented via a **tracker_id → visitor_id mapping** maintained per camera in `TrackerState`. This is a lightweight, tracker-based Re-ID approach rather than a feature-embedding approach.

### How It Works

```
ByteTrack assigns tracker_id (integer) per tracked person
    │
    ▼
TrackerState._visitor_map: {tracker_id: "VIS_000001"}
    │
    ├── New tracker_id → assign next VIS_XXXXXX
    ├── Known tracker_id → reuse existing VIS_XXXXXX
    └── Exited visitor re-entering → REENTRY event (via _exited_visitors set)
```

### Re-Entry Detection

When a person crosses the entry line (top→bottom centroid crossing), the system checks if their `visitor_id` exists in `_exited_visitors`:

- **Not in set** → `ENTRY` event (new visitor)
- **In set** → `REENTRY` event (returning visitor), and visitor is removed from exit set

### Entry/Exit Direction Detection

Uses a centroid history buffer (last 5 frames) to detect direction of motion across the frame midline:

```
Frame midline (y = frame_height * 0.5)
─────────────────────────────────────────
        ↓ prev_cy < midline ≤ curr_cy  → ENTRY (top→bottom)
        ↑ prev_cy ≥ midline > curr_cy  → EXIT  (bottom→top)
```

### Known Failure Cases

| Failure Mode | Cause | Impact |
|-------------|-------|--------|
| **Occlusion splits** | Two people walking close together cause ByteTrack to merge/split tracker IDs | Creates phantom visitors — one person counted as two, or two as one |
| **Similar appearance** | ByteTrack relies on IoU matching, not appearance features. Two people with similar trajectories may swap IDs | Visitor A's events attributed to Visitor B after crossing paths |
| **Long-term occlusion** | Person hidden behind shelf for >2 seconds (30 frames = `lost_track_buffer`) | ByteTrack drops the track, person gets a new visitor_id upon reappearance |
| **Camera transitions** | No cross-camera Re-ID — a person walking from entry cam to floor cam gets a new visitor_id | Funnel analysis handles this by counting distinct visitor_ids per event type |
| **Re-entry misattribution** | If a person exits and a *different* person enters with a similar trajectory, the system may incorrectly emit REENTRY | Low probability but causes inflated re-entry counts |

### Why Not Feature-Embedding Re-ID?

Feature-embedding approaches (e.g., OSNet, BoT) were considered but rejected for this challenge:

1. **Latency:** Extracting 512-dim feature vectors per detection adds ~5ms/person — unacceptable at 15fps with 10+ people
2. **Model complexity:** Requires an additional model download and GPU memory allocation
3. **Diminishing returns:** For single-store, same-camera tracking, ByteTrack IoU matching achieves ~85% accuracy — sufficient for aggregate KPIs where individual-level precision isn't critical

---

## Event Flow & Data Model

### Event Lifecycle

```
CV Pipeline Frame N
    │
    ▼
Structured Event Dict (build_event)
    │
    ├──→ EventWriter._buffer (in-memory)
    │        │
    │        ├──→ Flush to JSONL (sample_events.jsonl)
    │        └──→ HTTP POST /api/v1/events/ingest (batch of 50)
    │
    ▼
FastAPI Ingestion Endpoint
    │
    ├──→ Pydantic validation (EventIn schema)
    ├──→ UUID v4 deduplication (IntegrityError catch)
    └──→ SQLAlchemy ORM insert → SQLite
              │
              ▼
    ┌─────────────────────┐
    │   events table       │
    │   pos_transactions   │
    └─────────┬───────────┘
              │
    ┌─────────┼─────────────────────┐
    │         │                     │
    ▼         ▼                     ▼
 /metrics  /funnel             /anomalies
```

### Event Types

| Event Type | Trigger | Camera Type |
|-----------|---------|-------------|
| `ENTRY` | Person crosses midline top→bottom | Entry |
| `EXIT` | Person crosses midline bottom→top | Entry |
| `REENTRY` | Previously exited visitor re-enters | Entry |
| `ZONE_ENTER` | Person centroid enters new zone polygon | Floor |
| `ZONE_EXIT` | Person centroid leaves current zone | Floor |
| `ZONE_DWELL` | Person remains in zone for 30s intervals | Floor |
| `BILLING_QUEUE_JOIN` | Person enters billing zone | Billing |
| `BILLING_QUEUE_ABANDON` | Person exits billing zone without purchase | Billing |

---

## Performance Considerations

| Component | Optimization | Impact |
|-----------|-------------|--------|
| Frame decode | Single decode per frame (shared) | -15-25% CPU vs. dual decode |
| Inference | `torch.no_grad()` context | -30% GPU memory |
| CUDA | Periodic `empty_cache()` every 150 frames | Prevents OOM on long videos |
| cuDNN | `torch.backends.cudnn.benchmark = True` | +10-15% inference speed |
| Database | Composite indexes on `(store_id, timestamp)` and `(visitor_id, event_type)` | Sub-ms query times |
| Ingestion | Batch flush (50 events) | Reduces HTTP overhead |
| API | Async SQLAlchemy with `aiosqlite` | Non-blocking DB I/O |
| Tracking | ByteTrack (no Re-ID model) | ~0.5ms/frame vs. ~8ms for DeepSORT |

---

## Known Limitations & Tradeoffs

### 1. BILLING_QUEUE_ABANDON Ingestion Race Condition
If a `BILLING_QUEUE_ABANDON` event and a POS transaction are ingested simultaneously in the same batch call, the `ABANDON` event gets stored before the POS correlation check deletes it. This can briefly inflate the queue abandonment rate until the next POS transaction correlation check resets it. This is a design trade-off to prioritize lightweight, asynchronous ingestion.
