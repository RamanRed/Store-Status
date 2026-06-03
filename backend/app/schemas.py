"""
Pydantic request / response schemas for the Store Intelligence API.

All schemas match the Purplle Store Intelligence OS Phase 2 specification.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------

class EventType(str, Enum):
    """Strict event types accepted by the pipeline and ingestion API."""

    ENTRY = "ENTRY"
    EXIT = "EXIT"
    ZONE_ENTER = "ZONE_ENTER"
    ZONE_EXIT = "ZONE_EXIT"
    ZONE_DWELL = "ZONE_DWELL"
    BILLING_QUEUE_JOIN = "BILLING_QUEUE_JOIN"
    BILLING_QUEUE_ABANDON = "BILLING_QUEUE_ABANDON"
    REENTRY = "REENTRY"


class Severity(str, Enum):
    """Anomaly severity levels."""

    INFO = "INFO"
    WARN = "WARN"
    CRITICAL = "CRITICAL"


class FeedStatus(str, Enum):
    """Camera feed health status."""

    OK = "OK"
    STALE_FEED = "STALE_FEED"


class CameraType(str, Enum):
    """Registered camera types."""
    ENTRY   = "entry"
    FLOOR   = "floor"
    BILLING = "billing"


class CameraSourceType(str, Enum):
    """Supported camera source types."""
    WEBCAM = "webcam"
    RTSP = "rtsp"
    HTTP = "http"
    VIDEO_FILE = "video_file"


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------

class EventMetadata(BaseModel):
    """Nested metadata object in event challenge schema."""
    queue_depth: int | None = None
    sku_zone: str | None = None
    session_seq: int = 0


class EventIn(BaseModel):
    """
    Ingest input — maps to the challenge event schema.

    Validates event_id is a valid UUID v4 string.
    Supports either nested metadata block or flat fields.
    """

    event_id: str = Field(..., description="UUID v4 identifier for this event")
    store_id: str = Field(..., min_length=1)
    camera_id: str = Field(..., min_length=1)
    visitor_id: str = Field(..., min_length=1)
    event_type: EventType
    timestamp: datetime
    zone_id: str | None = None
    dwell_ms: int = Field(default=0, ge=0)
    is_staff: bool = False
    confidence: float = Field(..., ge=0.0, le=1.0)

    # Optional nested metadata object
    metadata: EventMetadata | None = None

    # Flat fields (fallback/pipeline compatibility)
    queue_depth: int | None = Field(default=None, ge=0)
    sku_zone: str | None = None
    session_seq: int = Field(default=0, ge=0)

    @field_validator("event_id")
    @classmethod
    def validate_uuid_v4(cls, v: str) -> str:
        """Ensure event_id is a valid UUID v4."""
        try:
            parsed = uuid.UUID(v, version=4)
            return str(parsed)
        except ValueError as exc:
            raise ValueError(f"event_id must be a valid UUID v4, got: {v!r}") from exc

    @model_validator(mode="after")
    def extract_metadata(self) -> EventIn:
        """If nested metadata is present, promote fields to top level."""
        if self.metadata is not None:
            if self.queue_depth is None:
                self.queue_depth = self.metadata.queue_depth
            if self.sku_zone is None:
                self.sku_zone = self.metadata.sku_zone
            if self.session_seq == 0:
                self.session_seq = self.metadata.session_seq
        return self

    model_config = {"from_attributes": True}


class CameraIn(BaseModel):
    """Input payload to register a camera."""
    camera_id: str = Field(..., min_length=1)
    store_id: str = Field(..., min_length=1)
    camera_type: CameraType
    label: str | None = None
    video_source: str = Field(..., min_length=1)
    source_type: CameraSourceType | None = None
    timezone: str = "Asia/Kolkata"
    clip_start_time: datetime | None = None
    is_active: bool = True

    @field_validator("camera_id", "store_id", "video_source", "label", mode="before")
    @classmethod
    def strip_whitespace(cls, v: Any) -> Any:
        if isinstance(v, str):
            return v.strip()
        return v

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, v: str) -> str:
        import pytz
        try:
            pytz.timezone(v)
            return v
        except pytz.UnknownTimeZoneError:
            raise ValueError(f"Unknown timezone: {v!r}. Use IANA format e.g. 'Asia/Kolkata'")

    @model_validator(mode="after")
    def detect_source_type(self) -> CameraIn:
        if not self.source_type:
            src = self.video_source.strip()
            if src.startswith("rtsp://"):
                self.source_type = CameraSourceType.RTSP
            elif src.startswith("http://") or src.startswith("https://"):
                self.source_type = CameraSourceType.HTTP
            elif src.isdigit():
                self.source_type = CameraSourceType.WEBCAM
            else:
                self.source_type = CameraSourceType.VIDEO_FILE
        return self


class CameraOut(CameraIn):
    """Output details of a registered camera."""
    source_type: CameraSourceType
    connection_status: str = "unknown"
    last_connected_at: datetime | None = None
    is_paused: bool = False
    pause_frame: int | None = None
    pause_reason: str | None = None
    added_at: datetime
    updated_at: datetime


class CameraUpdateIn(BaseModel):
    """Input payload to partial-update a camera."""
    label: str | None = None
    video_source: str | None = None
    timezone: str | None = None
    clip_start_time: datetime | None = None
    is_active: bool | None = None


class PosLineItemIn(BaseModel):
    """Real-time POS line item payload."""
    sku_id: str = Field(..., min_length=1)
    category: str | None = None
    quantity: int = Field(default=1, ge=1)
    unit_price_inr: float = Field(..., ge=0.0)


class PosTransactionIn(BaseModel):
    """Real-time POS transaction payload."""
    transaction_id: str = Field(..., min_length=1)
    store_id: str = Field(..., min_length=1)
    timestamp: datetime
    basket_value_inr: float = Field(..., ge=0.0)
    sku_ids: list[str] | None = None
    item_count: int | None = None
    line_items: list[PosLineItemIn] | None = None


# ---------------------------------------------------------------------------
# Response Schemas
# ---------------------------------------------------------------------------

class ValidationError(BaseModel):
    """A single validation error returned in ingest responses."""

    event_id: str | None = None
    error: str


class IngestResponse(BaseModel):
    """Response from POST /api/v1/events/ingest."""

    accepted: int = 0
    duplicates_skipped: int = 0
    validation_errors: list[ValidationError] = Field(default_factory=list)
    trace_id: str = Field(default_factory=lambda: str(uuid.uuid4()))


class PosIngestResponse(BaseModel):
    """Response from POST /api/v1/pos/transactions."""

    accepted: int = 0
    duplicates_skipped: int = 0
    trace_id: str = Field(default_factory=lambda: str(uuid.uuid4()))


# -- Metrics ----------------------------------------------------------------

class ZoneDwell(BaseModel):
    """Average dwell time for a single zone."""

    zone_id: str
    avg_dwell_ms: float


class MetricsResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/metrics."""

    store_id: str
    unique_visitors: int = 0
    avg_dwell_per_zone: list[ZoneDwell] = Field(default_factory=list)
    queue_depth_current: int = 0
    abandonment_rate: float = 0.0
    conversion_rate: float = 0.0
    correlated_purchases: int = 0
    data_confidence: str = "HIGH"


# -- Funnel -----------------------------------------------------------------

class FunnelStage(BaseModel):
    """A single stage in the visitor funnel."""

    stage: str
    label: str
    count: int = 0
    drop_off_pct: float = 0.0


class FunnelResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/funnel."""

    store_id: str
    stages: list[FunnelStage] = Field(default_factory=list)
    total_entries: int = 0
    total_purchases: int = 0


# -- Anomalies --------------------------------------------------------------

class Anomaly(BaseModel):
    """A detected anomaly with severity and suggested action."""

    anomaly_type: str
    severity: Severity
    detail: str
    suggested_action: str
    detected_at: datetime = Field(default_factory=lambda: datetime.now())
    metadata: dict[str, Any] = Field(default_factory=dict)


class AnomalyResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/anomalies."""

    store_id: str
    anomalies: list[Anomaly] = Field(default_factory=list)
    checked_at: datetime = Field(default_factory=lambda: datetime.now())


# -- Health -----------------------------------------------------------------

class StoreHealth(BaseModel):
    """Health status for a single store's camera feed."""

    store_id: str
    last_event_timestamp: datetime | None = None
    lag_minutes: float = 0.0
    feed_status: FeedStatus = FeedStatus.OK


class HealthResponse(BaseModel):
    """Response from GET /api/v1/health."""

    status: str = "ok"
    stores: list[StoreHealth] = Field(default_factory=list)
    total_events: int = 0
    checked_at: datetime = Field(default_factory=lambda: datetime.now())


# -- System Logs ------------------------------------------------------------

class SystemLogOut(BaseModel):
    """Output details of a system log."""
    log_id: int
    logged_at: datetime
    level: str
    service: str
    component: str | None = None
    store_id: str | None = None
    camera_id: str | None = None
    trace_id: str | None = None
    message: str
    metadata: dict[str, Any] | None = None

    @model_validator(mode="before")
    @classmethod
    def map_log_metadata(cls, data: Any) -> Any:
        if isinstance(data, dict):
            if "log_metadata" in data and "metadata" not in data:
                data["metadata"] = data["log_metadata"]
            return data
        # Avoid accessing data.metadata directly to prevent SQLAlchemy conflict
        attrs = ["log_id", "logged_at", "level", "service", "component", "store_id", "camera_id", "trace_id", "message"]
        out = {attr: getattr(data, attr, None) for attr in attrs}
        out["metadata"] = getattr(data, "log_metadata", None)
        return out

    model_config = {"from_attributes": True}


# -- Heatmap ----------------------------------------------------------------

class HeatmapZone(BaseModel):
    """Normalized heatmap metrics for a single zone."""
    zone_id: str
    visit_frequency: float  # 0 to 100
    avg_dwell: float        # 0 to 100


class HeatmapResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/heatmap."""
    store_id: str
    heatmap: list[HeatmapZone] = Field(default_factory=list)
    data_confidence: str


# -- Analytics --------------------------------------------------------------

class TrafficPoint(BaseModel):
    """Traffic datapoint representing count at a timestamp."""
    timestamp: datetime
    unique_visitors: int


class TrafficResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/traffic."""
    store_id: str
    granularity: str
    traffic_distribution: list[TrafficPoint]
    peak_hour: str | None = None


class ZoneTransition(BaseModel):
    """Transition statistics between zones."""
    from_zone: str
    to_zone: str
    count: int
    probability: float  # Value between 0.0 and 1.0


class ZoneFlowResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/zone-flow."""
    store_id: str
    transitions: list[ZoneTransition]


class ZoneSkuCorrelation(BaseModel):
    """Correlation stats between zone dwell time and transaction values."""
    zone_id: str
    avg_dwell_ms: float
    avg_basket_value_inr: float


class SkuCorrelationResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/sku-correlation."""
    store_id: str
    correlations: list[ZoneSkuCorrelation]


class VisitPatternsResponse(BaseModel):
    """Response from GET /api/v1/stores/{store_id}/visit-patterns."""
    store_id: str
    unique_visitors: int
    repeat_visitors_count: int
    repeat_visitor_ratio: float
    avg_session_duration_minutes: float



