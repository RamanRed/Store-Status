"""
pytest configuration for the Store Intelligence test suite.
Sets asyncio mode to 'auto' so all async tests run without explicit @pytest.mark.asyncio
(though we include the marks explicitly for clarity).
"""
import pytest


def pytest_configure(config):
    """Register asyncio mode."""
    config.addinivalue_line(
        "markers", "asyncio: mark test as async"
    )
