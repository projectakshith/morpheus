---
name: python
category: stacks
description: Modern Python 3.12+, FastAPI, Pydantic v2, and asyncio architecture
triggers: ["python", "fastapi", "pydantic", "asyncio", "python 3.12", "pytest", "ruff", "uv"]
---

# Modern Python 3.12+ Systems Architecture

Production Python in 2026 demands modern syntax (PEP 695 native type parameters), high-performance validation powered by Pydantic v2's Rust core, structured asynchronous concurrency (`asyncio.TaskGroup`), and rigorous dependency injection patterns in frameworks like FastAPI.

---

## 1. Modern Type System & Native Syntax (PEP 695)

Python 3.12+ deprecated the verbose `typing.TypeVar` and `typing.Union` boilerplate in favor of native syntax:

```python
# LEGACY ANTI-PATTERN (Python 3.8 - 3.10)
from typing import TypeVar, Union, Optional, List, Dict, Any
T = TypeVar("T")
UserID = Union[int, str]
def fetch_users(ids: List[UserID]) -> Optional[Dict[str, Any]]: ...

# MODERN SENIOR PATTERN (Python 3.12+)
type UserID = int | str
type JSONDict = dict[str, object]

class Repository[T]:
    """Native generic syntax with zero TypeVar boilerplate."""
    def __init__(self, table_name: str) -> None:
        self.table_name = table_name

    async def get_by_id(self, item_id: UserID) -> T | None:
        ...
```

---

## 2. Asynchronous Execution: `async def` vs. `def` Decision Tree

FastAPI and modern ASGI servers handle asynchronous and synchronous routes differently. Choosing incorrectly blocks the entire server event loop:

```
                            Is the operation doing:
                   - Database queries using asyncpg/aiosqlite?
                   - HTTP calls using httpx.AsyncClient?
                   - Pure asynchronous sleep / non-blocking timers?
                                  │
                   ┌──────────────┴──────────────┐
                  YES                            NO
                   │                              │
                   ▼                              ▼
            [Use async def]                  [Use def]
         Runs on the main event        FastAPI automatically runs
         loop. Must NEVER call         standard def in an external
         blocking synchronous code.   thread pool (up to 40 threads).
```

### Event Loop Starvation Rule
Never execute synchronous blocking I/O (e.g. `requests.get()`, `time.sleep()`, heavy CPU cryptography) inside an `async def` function. If you must call a synchronous library from an async function, offload it via `asyncio.to_thread()`:
```python
import asyncio
from app.legacy import heavy_sync_calculation

async def process_task(data: bytes) -> str:
    # Runs the blocking calculation in a separate worker thread
    result = await asyncio.to_thread(heavy_sync_calculation, data)
    return result
```

---

## 3. Structured Concurrency (`asyncio.TaskGroup`)

Never spawn unmanaged background tasks using `asyncio.create_task()` without lifecycle tracking. If one unmanaged task fails, its exception is lost and sibling tasks continue running blindly, wasting resources.

**Use `asyncio.TaskGroup` for structured concurrency**:
```python
import asyncio

async def fetch_metrics(tenant_id: str) -> dict[str, int]:
    await asyncio.sleep(0.05)
    return {"latency_ms": 12}

async def fetch_quota(tenant_id: str) -> dict[str, int]:
    await asyncio.sleep(0.05)
    return {"remaining": 500}

async def aggregate_dashboard(tenant_id: str) -> dict[str, object]:
    # Structured Concurrency: If either task raises an exception, the other is cancelled immediately!
    async with asyncio.TaskGroup() as tg:
        metrics_task = tg.create_task(fetch_metrics(tenant_id))
        quota_task = tg.create_task(fetch_quota(tenant_id))

    return {
        "tenant_id": tenant_id,
        "metrics": metrics_task.result(),
        "quota": quota_task.result(),
    }
```

---

## 4. Pydantic v2 Architecture & Immutability

Pydantic v2's core is written in Rust, offering a 5x–50x performance improvement. Configure Data Transfer Objects (DTOs) with strict immutability:

```python
from pydantic import BaseModel, ConfigDict, Field, field_validator, TypeAdapter

class CreateSessionRequest(BaseModel):
    # Enforce strict parsing, immutability, and rejection of unknown keys
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)

    session_title: str = Field(..., min_length=3, max_length=100)
    timeout_seconds: int = Field(default=3600, ge=60, le=86400)

    @field_validator("session_title")
    @classmethod
    def validate_title_no_newlines(cls, v: str) -> str:
        clean = v.strip()
        if "\n" in clean:
            raise ValueError("session_title must not contain newline characters")
        return clean

# Ad-hoc boundary validation without declaring full classes
IdListValidator = TypeAdapter(list[int])
clean_ids = IdListValidator.validate_python(["10", 20, "30"]) # Returns list[int]
```

---

## 5. FastAPI Production Architecture (Lifespan & Database DI)

```python
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

# 1. Engine & Session Factory
engine = create_async_engine("postgresql+asyncpg://user:pass@localhost:5432/app", pool_size=20)
AsyncSessionLocal = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

# 2. Application Lifespan (Startup / Shutdown hooks)
@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Verify database connection
    async with engine.begin() as conn:
        pass
    yield
    # Shutdown: Cleanly dispose connection pool
    await engine.dispose()

app = FastAPI(lifespan=lifespan)

# 3. Request-Scoped Session Dependency with Rollback Protection
async def get_db_session() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()
```

---

## 6. Testing Architecture (`pytest` & `httpx`)

Always override the `get_db_session` dependency in tests to guarantee database isolation:

```python
# tests/conftest.py
import pytest
from collections.abc import AsyncGenerator
from httpx import AsyncClient, ASGITransport
from app.main import app
from app.deps import get_db_session

async def override_test_db() -> AsyncGenerator[None, None]:
    # Yield an in-memory SQLite session or test-transaction session
    yield

app.dependency_overrides[get_db_session] = override_test_db

@pytest.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
```

---

## 7. Agent Anti-Patterns & Common Traps
*   **Swallowing Exceptions in `try/except Exception: pass`**: Never hide root cause errors. Log with `logger.exception()` or re-raise.
*   **Mutable Default Arguments**: Writing `def add_item(item, items=[])`. Default arguments are evaluated once at module load time. Use `items: list[str] | None = None`.
*   **Mixing Async with Sync SQLAlchemy**: Calling synchronous methods (`session.query()`) inside an async SQLAlchemy 2.0 session. Always use `await session.execute(select(...))`.
