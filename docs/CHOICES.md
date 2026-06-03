# Purplle Store Intelligence — Architecture Decision Records

> **Document Version:** 1.0  
> **Last Updated:** 2026-05-31  
> **Status:** Production

This document records the key architectural choices made during development, along with the alternatives considered and the rationale behind each decision.

---

## Table of Contents

1. [ADR-001: Model Selection — YOLO11s + Custom Weapon Weights](#adr-001-model-selection)
2. [ADR-002: Event Schema — 8 Event Types](#adr-002-event-schema-design)
3. [ADR-003: Database — PostgreSQL and Redis over SQLite](#adr-003-database--postgresql-and-redis-over-sqlite)
4. [ADR-004: Cross-Camera Re-ID Handoff — Redis Cache Key Structure](#adr-004-cross-camera-re-id-handoff--redis-cache-key-structure)

---

## ADR-001: Model Selection

### Decision

Use **YOLO11s** (pre-trained, `yolo11s.pt`) for person detection and a **custom-trained YOLO model** (`model_weights/weapon/best.pt`) for weapon detection.

### Context

The system requires two concurrent detection tasks:

| Task | Requirement |
|------|-------------|
| **Person Detection** | Real-time tracking of all visitors at ≥15 fps; high recall for entry counting |
| **Weapon Detection** | Domain-specific threat identification with low false-negative rate |

### Why YOLO11s for People

| Factor | YOLO11s | YOLO11m | YOLO11l | YOLOv8n |
|--------|---------|---------|---------|---------|
| **Parameters** | ~9.4M | ~20.1M | ~25.3M | ~3.2M |
| **mAP@50 (COCO)** | 46.8 | 51.5 | 53.4 | 37.3 |
| **Inference (T4 GPU)** | ~7ms | ~12ms | ~18ms | ~5ms |
| **Dual-model headroom** | ✅ Yes | ⚠️ Tight | ❌ No | ✅ Yes |

**YOLO11s was selected because:**

1. **Lightweight enough for dual-model deployment.** Running two models (weapon + people) on the same GPU requires each model to leave headroom. YOLO11s at ~9.4M params fits comfortably alongside the weapon model, even on a T4 (16GB VRAM).

2. **Sufficient accuracy for person detection.** We only detect class 0 (person) — a well-represented class in COCO. YOLO11s achieves >90% recall on person detection at conf=0.15, which is critical for entry counting where missed detections directly impact visitor metrics.

3. **Real-time capability.** At ~7ms inference per frame, YOLO11s can process 15fps with ~105ms budget remaining for the weapon model, tracking, and event emission.

4. **Auto-download simplicity.** `YOLO("yolo11s.pt")` auto-downloads pre-trained weights from the Ultralytics hub — zero manual model management for the people track.

**Why not YOLO11n (nano)?** While faster, YOLO11n's lower mAP leads to more missed detections at the frame edges, causing entry/exit direction detection to fail more frequently. The small size difference (~2ms) didn't justify the accuracy tradeoff.

### Why Custom Weights for Weapons

Off-the-shelf YOLO models trained on COCO do not include weapon-specific classes. The custom weapon model was trained because:

1. **Domain specificity.** Weapons (knives, guns, etc.) are not in the COCO-80 class set. A custom model trained on weapon-specific datasets (e.g., annotated security footage, synthetic augmentation) is required.

2. **Higher confidence threshold.** Weapon detection uses `conf ≥ 0.40` (vs. `0.15` for people) to minimize false alarms — a false weapon alert has high operational cost (store lockdown, police dispatch).

3. **Compact architecture.** The weapon model uses the same YOLO architecture family, allowing both models to share the same Ultralytics inference API and `torch.no_grad()` context without code branching.

### Alternatives Considered

| Alternative | Why Rejected |
|------------|-------------|
| **Single multi-class model** | Would require retraining YOLO on COCO + weapons. Class imbalance (millions of person annotations vs. thousands of weapon images) degrades both tasks. |
| **Faster R-CNN** | Higher accuracy but 3-5× slower inference — cannot hit 15fps with dual models. |
| **EfficientDet** | Good accuracy/speed tradeoff but lacks the Ultralytics ecosystem (ByteTrack integration, supervision library compatibility). |
| **YOLOv8** | Previous generation — YOLO11s offers better accuracy at similar speed. |

---

## ADR-002: Event Schema Design

### Decision

Define exactly **8 event types** that cover the complete visitor journey through a retail store:

```python
class EventType(str, Enum):
    ENTRY               = "ENTRY"
    EXIT                = "EXIT"
    ZONE_ENTER          = "ZONE_ENTER"
    ZONE_EXIT           = "ZONE_EXIT"
    ZONE_DWELL          = "ZONE_DWELL"
    BILLING_QUEUE_JOIN  = "BILLING_QUEUE_JOIN"
    BILLING_QUEUE_ABANDON = "BILLING_QUEUE_ABANDON"
    REENTRY             = "REENTRY"
```

### Context

The event schema must capture the full visitor funnel (entry → zone engagement → billing → purchase) while remaining machine-parseable for the KPI computation layer.

### Why These 8 Event Types

Each event type maps to a specific funnel stage or operational signal:

| Event Type | Funnel Stage | Business Signal |
|-----------|-------------|-----------------|
| `ENTRY` | Stage 1 — Footfall | Unique visitor count, hourly traffic patterns |
| `EXIT` | — | Session duration, exit timing |
| `REENTRY` | Stage 1 (return) | Repeat visit detection, loyalty signal |
| `ZONE_ENTER` | Stage 2 — Engagement | Category interest mapping (which zones get traffic) |
| `ZONE_EXIT` | Stage 2 (transition) | Path analysis, zone-to-zone flow |
| `ZONE_DWELL` | Stage 2 (depth) | Engagement quality — 30s interval heartbeats |
| `BILLING_QUEUE_JOIN` | Stage 3 — Intent | Purchase intent, queue depth tracking |
| `BILLING_QUEUE_ABANDON` | Stage 3 (churn) | Abandonment rate, queue friction signal |

### What Was Considered Changing

#### Option A: Single `BILLING_QUEUE` Event with Status Field

```python
# Considered but rejected:
BILLING_QUEUE = "BILLING_QUEUE"  # with metadata: {"action": "JOIN" | "ABANDON" | "COMPLETE"}
```

**Why rejected:**

1. **Query complexity.** Computing abandonment rate with a single event type requires filtering on a metadata field, which prevents simple `COUNT(event_type)` aggregations and forces JSON parsing in SQL.

2. **Schema clarity.** Separate `BILLING_QUEUE_JOIN` and `BILLING_QUEUE_ABANDON` events make the funnel drop-off calculation trivial:
   ```sql
   abandonment_rate = COUNT(BILLING_QUEUE_ABANDON) / COUNT(BILLING_QUEUE_JOIN)
   ```

3. **Index efficiency.** The compound index on `(visitor_id, event_type)` can efficiently filter to just JOIN or ABANDON events without scanning metadata.

#### Option B: Adding `PURCHASE` as an Event Type

```python
# Considered but rejected:
PURCHASE = "PURCHASE"
```

**Why rejected:** Purchases come from the POS system (CSV data), not from the CV pipeline. Mixing POS-originated events with CV-originated events in the same table would conflate two different data sources with different reliability characteristics. Instead, purchases are stored in a separate `pos_transactions` table and correlated via a 5-minute time-window match in the `/funnel` and `/metrics` endpoints.

#### Option C: Adding `WEAPON_DETECTED` as an Event Type

```python
# Considered but rejected:
WEAPON_DETECTED = "WEAPON_DETECTED"
```

**Why rejected:** Weapon alerts are fundamentally different from visitor journey events:

- They require **immediate** push notification (not batch ingestion)
- They carry different metadata (bounding box, frame number, confidence)
- They should not pollute the visitor funnel or affect KPI computations

Weapon detections are routed to a separate in-memory `Queue` and exposed via the alert system, not the events table.

### Schema Fields

Each event carries these fields, designed for both real-time ingestion and offline analytics:

| Field | Type | Purpose |
|-------|------|---------|
| `event_id` | UUID v4 | Deduplication key (idempotent upserts) |
| `store_id` | String | Multi-store partitioning |
| `camera_id` | String | Source attribution |
| `visitor_id` | String | `VIS_XXXXXX` — tracker-assigned identity |
| `event_type` | Enum (8) | Event classification |
| `timestamp` | ISO-8601 | Frame-derived timestamp |
| `zone_id` | String? | Zone name (null for entry cam events) |
| `dwell_ms` | Int | Cumulative dwell time in zone |
| `is_staff` | Bool | HSV-based staff classification |
| `confidence` | Float [0,1] | Detection model confidence score |
| `queue_depth` | Int? | Billing queue depth at event time |
| `sku_zone` | String? | Reserved for future SKU-zone mapping |
| `session_seq` | Int | Per-visitor sequence counter |

---

## ADR-003: Database — PostgreSQL and Redis over SQLite

### Decision

Use **PostgreSQL** (via `asyncpg` + async SQLAlchemy) as the primary database, and **Redis** (via `redis-py` async client) as the caching layer for high-throughput live snapshot streams.

### Context

The system needs to store ingested events, POS transactions, camera configuration registries, and structured logs. It also needs to support high-throughput, transient frame snapshots generated by the computer vision pipeline workers and streamed live to operator browsers.

### Why PostgreSQL + Redis

| Factor | PostgreSQL + Redis | SQLite |
|--------|---------------------|--------|
| **Deployment** | Multi-container setup (Docker Compose orchestrated) | Embedded — single file |
| **Concurrency** | Full MVCC — high write/read concurrency | WAL mode — concurrent readers, serialized writes |
| **Data Integrity** | Strict savepoint validation (`begin_nested()`) | Limited schema/lock isolations |
| **Cache Layer** | Redis with auto-expiring frame cache (TTL) | Disk writes or in-memory DB locks |
| **Scale** | Multi-node ready, standard database drainage | Single-node bound |

### Rationale

1. **Production Readiness.** A unified store intelligence platform requires concurrent database writes from multiple camera pipeline workers and the POS terminals, alongside ongoing query requests for KPI metrics and real-time alerts. PostgreSQL handles high concurrent connection pools and row-level locking natively.

2. **Idempotency with Nested Savepoints.** PostgreSQL requires robust sub-transaction handling to skip constraint violations (such as duplicate `event_id` or `transaction_id`) without aborting the entire active transaction block. This is handled cleanly via `db.begin_nested()` savepoints, ensuring that single duplicate items do not block batch insertions.

3. **High-Frequency Caching.** Storing live video frame snapshots (captured every 2 seconds per camera) in PostgreSQL would cause excessive write amplification and bloat the primary database. Redis handles this seamlessly by acting as an in-memory key-value cache with an automatic 5-minute Time-To-Live (TTL).

4. **Structured Log Drainage.** The structured log tables (`system_logs`) collect operations metrics, camera status changes, and critical security warnings. PostgreSQL indexes on descending `logged_at` timestamps and severity level support near-instant log queries from operator dashboards without local file system access.

---

## ADR-004: Cross-Camera Re-ID Handoff — Redis Cache Key Structure

### Decision

Use a single Redis key pattern `pipeline:last_exit:{store_id}` per store to cache the last exited visitor ID and hand it off to the next appearing visitor on the floor.

### Rationale & Tradeoffs

For a lightweight cross-camera re-identification (Re-ID) handoff, using a Redis cache with a 20-second timeout provides near-instantaneous handoffs without the resource-heavy latency of feature-extraction/embedding comparison models (e.g. OSNet). 

**Known Limitation:**
Because the cache key is store-wide (`pipeline:last_exit:{store_id}`), it only tracks a single exit at any given time. If two visitors exit within the 20-second window, the second exit will overwrite the first visitor's ID in Redis. Consequently, the next visitor appearing on the floor camera will inherit the second visitor's ID, potentially leading to tracker misassignments under simultaneous exits. For the low-to-medium traffic workload of this tech challenge, this is an acceptable tradeoff for zero-latency execution, but would require camera-to-camera specific key mapping or geometric entry/exit region mapping in higher traffic production settings.
