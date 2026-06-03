"""
SQLAlchemy ORM table definitions for the Store Intelligence API.

Tables:
    - events: All visitor/security events ingested from the CV pipeline.
    - pos_transactions: POS purchase records loaded from CSV on startup.
    - camera_registry: Registered cameras, type, layout, status, and config.
    - system_logs: Business-significant system logs.
    - frame_snapshot_index: Latest captured frame snapshot metadata index.
"""

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    ForeignKey,
    JSON,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _utcnow() -> datetime:
    """Return timezone-aware UTC now."""
    return datetime.now(timezone.utc)


class Event(Base):
    """
    Represents a single visitor or security event captured by the CV pipeline.

    Events are uniquely identified by ``event_id`` (UUID v4).
    """

    __tablename__ = "events"

    # Primary key
    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)

    # Core identifiers
    store_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    camera_id: Mapped[str] = mapped_column(String(64), nullable=False)
    visitor_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)

    # Temporal (TIMESTAMPTZ)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

    # Zone & dwell
    zone_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    dwell_ms: Mapped[int] = mapped_column(Integer, default=0)

    # Classification
    is_staff: Mapped[bool] = mapped_column(Boolean, default=False)
    confidence: Mapped[float] = mapped_column(Float, nullable=False)

    # Queue
    queue_depth: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Retail
    sku_zone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    session_seq: Mapped[int] = mapped_column(Integer, nullable=False)

    # Metadata
    ingested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )

    # Composite indexes for query performance
    __table_args__ = (
        Index("ix_events_store_timestamp", "store_id", "timestamp"),
        Index("ix_events_visitor_type", "visitor_id", "event_type"),
        Index("ix_events_store_type", "store_id", "event_type"),
    )

    def __repr__(self) -> str:
        return (
            f"<Event(event_id={self.event_id!r}, type={self.event_type!r}, "
            f"visitor={self.visitor_id!r})>"
        )


class PosTransaction(Base):
    """
    A POS (Point-of-Sale) purchase transaction.
    """

    __tablename__ = "pos_transactions"

    transaction_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    store_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    basket_value_inr: Mapped[float] = mapped_column(Float, nullable=False)
    correlated_visitor_id: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    sku_ids: Mapped[list | None] = mapped_column(JSON, nullable=True)
    item_count: Mapped[int | None] = mapped_column(Integer, nullable=True)

    def __repr__(self) -> str:
        return (
            f"<PosTransaction(id={self.transaction_id!r}, "
            f"store={self.store_id!r}, value={self.basket_value_inr})>"
        )


class PosLineItem(Base):
    """
    Individual items inside a POS transaction for detailed SKU analysis.
    """

    __tablename__ = "pos_line_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    transaction_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pos_transactions.transaction_id"), nullable=False, index=True
    )
    store_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    sku_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    category: Mapped[str | None] = mapped_column(String(64), nullable=True)
    quantity: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    unit_price_inr: Mapped[float] = mapped_column(Float, nullable=False)

    def __repr__(self) -> str:
        return f"<PosLineItem(sku={self.sku_id!r}, qty={self.quantity}, price={self.unit_price_inr})>"


class CameraRegistry(Base):
    """
    Represents a registered camera in the system.
    """

    __tablename__ = "camera_registry"

    camera_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    store_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    camera_type: Mapped[str] = mapped_column(String(16), nullable=False)
    label: Mapped[str | None] = mapped_column(String(128), nullable=True)
    video_source: Mapped[str] = mapped_column(String, nullable=False)
    source_type: Mapped[str] = mapped_column(String(16), default="video_file", nullable=False)
    connection_status: Mapped[str] = mapped_column(String(16), default="unknown", nullable=False)
    last_connected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    timezone: Mapped[str] = mapped_column(String(64), default="Asia/Kolkata", nullable=False)
    clip_start_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False, index=True)
    is_paused: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    pause_frame: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pause_reason: Mapped[str | None] = mapped_column(String, nullable=True)
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow
    )

    def __repr__(self) -> str:
        return f"<CameraRegistry(id={self.camera_id!r}, store={self.store_id!r}, active={self.is_active})>"


class SystemLog(Base):
    """
    Business-significant system logs table.
    """

    __tablename__ = "system_logs"

    log_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    logged_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, index=True
    )
    level: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    service: Mapped[str] = mapped_column(String(32), nullable=False)
    component: Mapped[str | None] = mapped_column(String(64), nullable=True)
    store_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    camera_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    trace_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    message: Mapped[str] = mapped_column(String, nullable=False)
    log_metadata: Mapped[dict | None] = mapped_column("metadata", JSON, nullable=True)

    def __repr__(self) -> str:
        return f"<SystemLog(id={self.log_id}, level={self.level!r}, service={self.service!r})>"


class FrameSnapshotIndex(Base):
    """
    Metadata index of the latest captured frame snapshot per camera.
    """

    __tablename__ = "frame_snapshot_index"

    camera_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("camera_registry.camera_id"), primary_key=True
    )
    store_id: Mapped[str] = mapped_column(String(64), nullable=False)
    frame_number: Mapped[int] = mapped_column(Integer, nullable=False)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    redis_key: Mapped[str] = mapped_column(String(128), nullable=False)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    detection_count: Mapped[int] = mapped_column(Integer, default=0)

    def __repr__(self) -> str:
        return f"<FrameSnapshotIndex(camera={self.camera_id!r}, frame={self.frame_number})>"
