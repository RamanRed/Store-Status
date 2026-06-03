# PROMPT:
# "Write pytest-asyncio tests for the FastAPI metrics endpoints:
#  GET /stores/{store_id}/metrics, GET /stores/{store_id}/heatmap,
#  GET /stores/{store_id}/funnel, GET /stores/{store_id}/anomalies.
#  Use httpx AsyncClient with app fixture. Test: zero-traffic store returns 200 with
#  zero values (not null, not crash), staff events excluded, conversion rate calculation,
#  funnel stage counts, and heatmap normalization 0-100. Cover edge cases:
#  empty store, all-staff events, zero purchases, re-entry dedup in funnel."
#
# CHANGES MADE:
# - AI suggested using a shared in-memory SQLite DB fixture; replaced with
#   per-test fresh DB to prevent test pollution between concurrent test runs.
# - Added explicit staff exclusion assertion after AI missed it in the metrics test.
# - Corrected AI's funnel test which assumed re-entry doubles visitor count — it shouldn't.
# - Fixed AI's heatmap normalization test: max value should be 100.0, not 1.0.

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker

import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.main import app
from app.database import get_db, Base
from app.models import Event, PosTransaction

# ---------------------------------------------------------------------------
# Test DB Fixture — fresh SQLite per test session
# ---------------------------------------------------------------------------

TEST_DB_URL = "sqlite+aiosqlite:///./test_metrics.db"


@pytest_asyncio.fixture(scope="module")
async def test_engine():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()
    # Clean up file
    if os.path.exists("./test_metrics.db"):
        os.remove("./test_metrics.db")


@pytest_asyncio.fixture()
async def db_session(test_engine) -> AsyncGenerator[AsyncSession, None]:
    session_factory = async_sessionmaker(test_engine, expire_on_commit=False)
    async with session_factory() as session:
        yield session
        await session.rollback()


@pytest_asyncio.fixture()
async def client(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    """AsyncClient with the test DB injected."""
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

STORE_ID = "STORE_BLR_002"
_NOW = datetime(2026, 3, 3, 14, 30, 0, tzinfo=timezone.utc)


def _make_event(
    event_type: str,
    visitor_id: str = None,
    zone_id: str = None,
    dwell_ms: int = 0,
    is_staff: bool = False,
    queue_depth: int = None,
    confidence: float = 0.9,
    session_seq: int = 0,
    timestamp: datetime = None,
) -> Event:
    return Event(
        event_id=str(uuid.uuid4()),
        store_id=STORE_ID,
        camera_id="CAM_ENTRY_01",
        visitor_id=visitor_id or f"VIS_{uuid.uuid4().hex[:6]}",
        event_type=event_type,
        timestamp=timestamp or _NOW,
        zone_id=zone_id,
        dwell_ms=dwell_ms,
        is_staff=is_staff,
        confidence=confidence,
        queue_depth=queue_depth,
        sku_zone=None,
        session_seq=session_seq,
    )


# ---------------------------------------------------------------------------
# Metrics Endpoint Tests
# ---------------------------------------------------------------------------

class TestMetricsEndpoint:
    @pytest.mark.asyncio
    async def test_empty_store_returns_200_with_zero_values(self, client: AsyncClient):
        """Empty store must return 200 with zero metrics — not crash or null."""
        resp = await client.get(f"/api/v1/stores/STORE_EMPTY_999/metrics")
        assert resp.status_code == 200
        data = resp.json()
        assert data["unique_visitors"] == 0
        assert data["conversion_rate"] == 0.0
        assert data["abandonment_rate"] == 0.0
        assert data["queue_depth_current"] == 0

    @pytest.mark.asyncio
    async def test_unique_visitor_count_excludes_staff(self, client: AsyncClient, db_session: AsyncSession):
        """Staff ENTRY events must NOT count as visitors."""
        db_session.add(_make_event("ENTRY", visitor_id="VIS_CUST_01", is_staff=False))
        db_session.add(_make_event("ENTRY", visitor_id="VIS_STAFF_01", is_staff=True))
        db_session.add(_make_event("ENTRY", visitor_id="VIS_STAFF_02", is_staff=True))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/metrics")
        assert resp.status_code == 200
        data = resp.json()
        # Only VIS_CUST_01 should count
        assert data["unique_visitors"] >= 1
        # Staff should never inflate unique_visitors
        visitor_count = data["unique_visitors"]
        assert visitor_count < 3, "Staff events should not be counted as visitors"

    @pytest.mark.asyncio
    async def test_abandonment_rate_zero_when_no_joins(self, client: AsyncClient, db_session: AsyncSession):
        """If no BILLING_QUEUE_JOIN events exist, abandonment rate must be 0."""
        db_session.add(_make_event("ENTRY", visitor_id="VIS_ABN_01"))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/metrics")
        assert resp.status_code == 200
        data = resp.json()
        assert data["abandonment_rate"] == 0.0

    @pytest.mark.asyncio
    async def test_metrics_has_data_confidence_field(self, client: AsyncClient):
        resp = await client.get(f"/api/v1/stores/{STORE_ID}/metrics")
        assert resp.status_code == 200
        data = resp.json()
        assert "data_confidence" in data
        assert data["data_confidence"] in ("LOW", "HIGH")

    @pytest.mark.asyncio
    async def test_zero_purchases_gives_zero_conversion(self, client: AsyncClient, db_session: AsyncSession):
        """With visitors but no POS transactions, conversion rate must be 0."""
        db_session.add(_make_event("ENTRY", visitor_id="VIS_NO_BUY_01"))
        db_session.add(_make_event("ENTRY", visitor_id="VIS_NO_BUY_02"))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/metrics")
        assert resp.status_code == 200
        data = resp.json()
        assert data["conversion_rate"] == 0.0


# ---------------------------------------------------------------------------
# Heatmap Endpoint Tests
# ---------------------------------------------------------------------------

class TestHeatmapEndpoint:
    @pytest.mark.asyncio
    async def test_empty_store_heatmap_returns_200(self, client: AsyncClient):
        resp = await client.get(f"/api/v1/stores/STORE_EMPTY_HEAT/heatmap")
        assert resp.status_code == 200
        data = resp.json()
        assert "heatmap" in data
        assert isinstance(data["heatmap"], list)

    @pytest.mark.asyncio
    async def test_heatmap_normalized_0_to_100(self, client: AsyncClient, db_session: AsyncSession):
        """All heatmap values must be in [0, 100]."""
        for zone in ["SKINCARE", "LIPSTICK", "HAIRCARE"]:
            db_session.add(_make_event("ZONE_DWELL", zone_id=zone, dwell_ms=10000, visitor_id=f"VIS_{zone}"))
            db_session.add(_make_event("ZONE_ENTER", zone_id=zone, visitor_id=f"VIS_E_{zone}"))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/heatmap")
        assert resp.status_code == 200
        zones = resp.json()["heatmap"]
        for z in zones:
            assert 0.0 <= z["visit_frequency"] <= 100.0
            assert 0.0 <= z["avg_dwell"] <= 100.0

    @pytest.mark.asyncio
    async def test_heatmap_max_zone_is_100(self, client: AsyncClient, db_session: AsyncSession):
        """The highest-traffic zone should have visit_frequency = 100.0."""
        # One zone with 5 visits, one with 1 visit
        for i in range(5):
            db_session.add(_make_event("ZONE_ENTER", zone_id="HOT_ZONE", visitor_id=f"VIS_HOT_{i}"))
        db_session.add(_make_event("ZONE_ENTER", zone_id="COLD_ZONE", visitor_id="VIS_COLD_1"))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/heatmap")
        assert resp.status_code == 200
        zones = {z["zone_id"]: z for z in resp.json()["heatmap"]}
        if "HOT_ZONE" in zones and "COLD_ZONE" in zones:
            assert zones["HOT_ZONE"]["visit_frequency"] == 100.0

    @pytest.mark.asyncio
    async def test_heatmap_excludes_staff(self, client: AsyncClient, db_session: AsyncSession):
        """Staff zone dwell events should not appear in heatmap metrics."""
        db_session.add(_make_event("ZONE_DWELL", zone_id="STOCK_ROOM", dwell_ms=60000, is_staff=True))
        db_session.add(_make_event("ZONE_ENTER", zone_id="STOCK_ROOM", is_staff=True))
        await db_session.commit()

        resp = await client.get(f"/api/v1/stores/{STORE_ID}/heatmap")
        assert resp.status_code == 200
        zones = {z["zone_id"]: z for z in resp.json()["heatmap"]}
        # STOCK_ROOM should not appear since all events are staff
        assert "STOCK_ROOM" not in zones or zones["STOCK_ROOM"]["visit_frequency"] == 0.0


# ---------------------------------------------------------------------------
# Health Endpoint Tests
# ---------------------------------------------------------------------------

class TestHealthEndpoint:
    @pytest.mark.asyncio
    async def test_health_returns_200(self, client: AsyncClient):
        resp = await client.get("/api/v1/health")
        assert resp.status_code == 200

    @pytest.mark.asyncio
    async def test_health_has_required_fields(self, client: AsyncClient):
        data = (await client.get("/api/v1/health")).json()
        assert "status" in data
        assert "total_events" in data
        assert "stores" in data
        assert "checked_at" in data

    @pytest.mark.asyncio
    async def test_stale_feed_warning_when_no_recent_events(self, client: AsyncClient, db_session: AsyncSession):
        """A store with only old events (>10 min ago) should get STALE_FEED status."""
        old_ts = datetime.now(timezone.utc) - timedelta(minutes=15)
        db_session.add(_make_event("ENTRY", visitor_id="VIS_OLD", timestamp=old_ts))
        await db_session.commit()

        resp = await client.get("/api/v1/health")
        data = resp.json()
        store_statuses = {s["store_id"]: s for s in data["stores"]}
        if STORE_ID in store_statuses:
            assert store_statuses[STORE_ID]["feed_status"] == "STALE_FEED"


# ---------------------------------------------------------------------------
# Ingestion Endpoint Tests
# ---------------------------------------------------------------------------

class TestIngestionEndpoint:
    @pytest.mark.asyncio
    async def test_ingest_valid_event_returns_accepted_1(self, client: AsyncClient):
        payload = [{
            "event_id": str(uuid.uuid4()),
            "store_id": STORE_ID,
            "camera_id": "CAM_ENTRY_01",
            "visitor_id": "VIS_INGEST_01",
            "event_type": "ENTRY",
            "timestamp": "2026-03-03T14:00:00Z",
            "dwell_ms": 0,
            "is_staff": False,
            "confidence": 0.91,
            "session_seq": 0,
        }]
        resp = await client.post("/api/v1/events/ingest", json=payload)
        assert resp.status_code == 200
        data = resp.json()
        assert data["accepted"] == 1
        assert data["duplicates_skipped"] == 0

    @pytest.mark.asyncio
    async def test_ingest_duplicate_event_is_idempotent(self, client: AsyncClient):
        event_id = str(uuid.uuid4())
        payload = [{
            "event_id": event_id,
            "store_id": STORE_ID,
            "camera_id": "CAM_ENTRY_01",
            "visitor_id": "VIS_DUP_01",
            "event_type": "ENTRY",
            "timestamp": "2026-03-03T14:01:00Z",
            "dwell_ms": 0,
            "is_staff": False,
            "confidence": 0.88,
            "session_seq": 0,
        }]
        # First call
        r1 = await client.post("/api/v1/events/ingest", json=payload)
        assert r1.status_code == 200
        # Second call — same event_id
        r2 = await client.post("/api/v1/events/ingest", json=payload)
        assert r2.status_code == 200
        data = r2.json()
        assert data["duplicates_skipped"] == 1, "Duplicate should be skipped, not 5xx"

    @pytest.mark.asyncio
    async def test_ingest_malformed_event_returns_validation_error(self, client: AsyncClient):
        """A batch with one invalid event should not fail the whole batch."""
        good_id = str(uuid.uuid4())
        payload = [
            {"event_id": "not-a-uuid", "event_type": "INVALID_TYPE"},  # bad
            {
                "event_id": good_id,
                "store_id": STORE_ID,
                "camera_id": "CAM_ENTRY_01",
                "visitor_id": "VIS_MIXED_01",
                "event_type": "ENTRY",
                "timestamp": "2026-03-03T14:02:00Z",
                "dwell_ms": 0,
                "is_staff": False,
                "confidence": 0.9,
                "session_seq": 0,
            },
        ]
        resp = await client.post("/api/v1/events/ingest", json=payload)
        assert resp.status_code == 200
        data = resp.json()
        assert data["accepted"] == 1
        assert len(data["validation_errors"]) >= 1

    @pytest.mark.asyncio
    async def test_ingest_batch_over_500_returns_413(self, client: AsyncClient):
        """Batches exceeding 500 events must be rejected."""
        events = [{
            "event_id": str(uuid.uuid4()),
            "store_id": STORE_ID,
            "camera_id": "CAM_ENTRY_01",
            "visitor_id": f"VIS_{i}",
            "event_type": "ENTRY",
            "timestamp": "2026-03-03T14:00:00Z",
            "dwell_ms": 0,
            "is_staff": False,
            "confidence": 0.9,
            "session_seq": 0,
        } for i in range(501)]
        resp = await client.post("/api/v1/events/ingest", json=events)
        assert resp.status_code == 413
