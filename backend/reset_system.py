import os
import sys
import asyncio
from pathlib import Path

# Add backend directory to path
backend_dir = Path(__file__).resolve().parent
sys.path.insert(0, str(backend_dir))

# Load environment
from dotenv import load_dotenv
load_dotenv(dotenv_path=backend_dir / ".env")
if not os.getenv("DATABASE_URL"):
    load_dotenv(dotenv_path=backend_dir.parent / ".env")

# 1. Delete SQLite database file
db_path = backend_dir / "data" / "store_intelligence.db"
if db_path.exists():
    try:
        os.remove(db_path)
        print(f"Deleted SQLite database at {db_path}")
    except Exception as e:
        print(f"Error deleting SQLite database: {e}")
else:
    print("SQLite database file not found, skipping delete.")

# 2. Flush Redis database
try:
    import redis
    redis_url = os.getenv("REDIS_URL", "redis://localhost:6380/0")
    r = redis.from_url(redis_url)
    r.flushall()
    print(f"Flushed Redis database at {redis_url}")
except Exception as e:
    print(f"Error flushing Redis: {e}")

# 3. Re-create tables
try:
    print("Re-creating database tables...")
    from app.database import create_tables
    asyncio.run(create_tables())
    print("Tables re-created successfully.")
except Exception as e:
    print(f"Error re-creating tables: {e}")
