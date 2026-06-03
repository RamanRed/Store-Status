"""
Database engine and session factory for the Store Intelligence API.

Uses async SQLAlchemy with aiosqlite for non-blocking database operations.
SQLite database stored at data/store_intelligence.db.
"""

import os
from pathlib import Path
from typing import AsyncGenerator

from dotenv import load_dotenv

# Try loading from current directory, then parent directory (root workspace)
load_dotenv()
if not os.getenv("DATABASE_URL"):
    load_dotenv(dotenv_path=Path(__file__).resolve().parent.parent.parent / ".env")

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

_DATA_DIR = Path(__file__).resolve().parent.parent / "data"
_DATA_DIR.mkdir(parents=True, exist_ok=True)

DATABASE_URL: str = os.getenv(
    "DATABASE_URL",
    "postgresql+asyncpg://purplle:purplle_secret@localhost:5432/store_intelligence",
)

# ---------------------------------------------------------------------------
# Engine & Session
# ---------------------------------------------------------------------------

# Configure connection pool settings only for non-sqlite databases (like Postgres)
engine_kwargs = {
    "pool_pre_ping": True, # auto-reconnect on stale connections
    "echo": False,
}
if not DATABASE_URL.startswith("sqlite"):
    engine_kwargs["pool_size"] = 10
    engine_kwargs["max_overflow"] = 20

engine = create_async_engine(
    DATABASE_URL,
    **engine_kwargs
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

import redis.asyncio as aioredis

_redis_client: aioredis.Redis | None = None

async def get_redis() -> aioredis.Redis:
    """Return the shared async Redis client. Created on first call."""
    global _redis_client
    if _redis_client is None:
        redis_url = os.getenv("REDIS_URL", "redis://localhost:6379/0")
        _redis_client = aioredis.from_url(
            redis_url,
            decode_responses=False,
            socket_timeout=30.0,
            socket_connect_timeout=30.0,
        )
    return _redis_client

async def close_redis() -> None:
    global _redis_client
    if _redis_client:
        await _redis_client.aclose()
        _redis_client = None


# ---------------------------------------------------------------------------
# Declarative Base
# ---------------------------------------------------------------------------

class Base(DeclarativeBase):
    """Shared declarative base for all ORM models."""
    pass


# ---------------------------------------------------------------------------
# Dependency — FastAPI injection
# ---------------------------------------------------------------------------

async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Yield an async database session, auto-closing on exit."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


# ---------------------------------------------------------------------------
# Table creation helper (called on app startup)
# ---------------------------------------------------------------------------

async def create_tables() -> None:
    """Create all tables defined in ORM models."""
    async with engine.begin() as conn:
        from app.models import Event, PosTransaction  # noqa: F401 — side-effect import
        await conn.run_sync(Base.metadata.create_all)


async def dispose_engine() -> None:
    """Gracefully dispose the engine on shutdown."""
    await engine.dispose()
