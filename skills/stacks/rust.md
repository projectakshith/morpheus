---
name: rust
category: stacks
description: Systems programming, memory safety, Tokio async, and Cargo workspaces
triggers: ["rust", "cargo", "tokio", "thiserror", "anyhow", "rustlang", "borrow checker"]
---

# Production Rust Systems Engineering & Memory Safety

Rust guarantees memory safety and thread safety without a garbage collector through its compile-time ownership and borrow checking rules. Production Rust architectures decouple domains via Cargo workspaces, apply structured error handling (`thiserror` for typed domain errors, `anyhow` for application contexts), and guard Tokio async worker threads from synchronous starvation via `spawn_blocking`.

---

## 1. Project Architecture: Cargo Workspaces

As a Rust codebase grows, keeping everything in a single monolithic crate causes soaring compilation times and poor domain boundary enforcement. Use a **Cargo Workspace**:

```text
rust-workspace/
├── Cargo.toml               # Workspace manifest
├── crates/
│   ├── domain/              # Pure domain entities, value types & traits (uses thiserror)
│   ├── storage/             # SQLx / Redis persistence adapter (uses thiserror)
│   └── api-server/          # Binary entry point, Tokio runtime, Axum HTTP (uses anyhow)
```

#### Root `Cargo.toml`:
```toml
[workspace]
members = [
    "crates/domain",
    "crates/storage",
    "crates/api-server",
]
resolver = "2"
```

---

## 2. Error Architecture: `thiserror` vs. `anyhow`

Never use `anyhow` inside reusable domain crates or libraries, and never use manual error strings:

```
  [crates/storage] ──(thiserror)──> [crates/domain] ──(thiserror)──> [crates/api-server] ──(anyhow)──> Client
   StorageError::NotFound           DomainError::InvalidState        .context("Booting server")
```

### 1. Reusable / Domain Crates (`thiserror`)
Callers must programmatically pattern match on distinct error conditions:
```rust
// crates/domain/src/errors.rs
use thiserror::Error;

#[derive(Error, Debug)]
pub enum DomainError {
    #[error("Validation failed: {0}")]
    ValidationError(String),

    #[error("Entity with id '{0}' was not found")]
    NotFound(String),

    #[error("Operation '{0}' timed out")]
    Timeout(String),
}
```

### 2. Application Entry Point (`anyhow`)
At the application binary boundary, bubble errors up with contextual breadcrumbs:
```rust
// crates/api-server/src/main.rs
use anyhow::{Context, Result};
use storage::DatabasePool;

#[tokio::main]
async fn main() -> Result<()> {
    let db = DatabasePool::connect("postgres://...")
        .await
        .context("Failed to initialize PostgreSQL pool during application startup")?;

    Ok(())
}
```

---

## 3. Tokio Async Runtime & The `spawn_blocking` Boundary

Tokio utilizes a multi-threaded work-stealing cooperative scheduler. If an asynchronous function runs **heavy CPU computation** (e.g. cryptography, image compression) or **synchronous blocking I/O** (e.g. `std::fs`, legacy blocking drivers), it **starves the worker thread**, preventing other async tasks on that thread from progressing.

### Offloading Blocking Work via `spawn_blocking`
```rust
use tokio::task;
use anyhow::{Context, Result};

pub async fn compute_sha256_hash(data: Vec<u8>) -> Result<[u8; 32]> {
    // Offload CPU-heavy computation to Tokio's dedicated blocking thread pool
    let digest = task::spawn_blocking(move || {
        // Runs on a separate OS thread without stalling the async event loop
        ring::digest::digest(&ring::digest::SHA256, &data)
    })
    .await
    .context("Compute task panicked or was aborted")?;

    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    Ok(out)
}
```

---

## 4. Message-Passing Concurrency (Tokio Channels)

Do not share mutable state protected by heavy locks across disparate async tasks if message passing can express the design:
*   **`tokio::sync::mpsc` (Multi-Producer, Single-Consumer)**: Work queues and background job dispatching. Always use **bounded channels** (`mpsc::channel(100)`) to provide backpressure.
*   **`tokio::sync::broadcast`**: Pub/sub notifications across multiple listening tasks (e.g. graceful shutdown signals).
*   **`tokio::sync::watch`**: Low-frequency configuration or state updates where only the latest value matters.

---

## 5. Invariant Enforcement: The Newtype Pattern

Prevent primitive obsession by wrapping raw types in zero-cost newtype wrappers:

```rust
// ANTI-PATTERN: Primitive obsession (easy to swap user_id and account_id)
fn transfer(user_id: String, account_id: String, amount: u64) { ... }

// SENIOR PATTERN: Zero-cost newtypes make invalid usage a compile error
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct UserId(String);

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AccountId(String);

impl UserId {
    pub fn parse(raw: String) -> Result<Self, &'static str> {
        if raw.starts_with("usr_") {
            Ok(Self(raw))
        } else {
            Err("UserId must start with 'usr_'")
        }
    }
}
```

---

## 6. Agent Anti-Patterns & Catastrophic Traps
*   **Excessive `.clone()` to Appease the Compiler**: Cloning large heap structures (`Vec<T>`, `String`) repeatedly to bypass borrow checker errors instead of restructuring ownership or passing borrowed slices (`&[T]`, `&str`).
*   **Holding a MutexGuard Across an `.await`**: Holding a standard `std::sync::MutexGuard` across an `.await` boundary causes a compile error or deadlock because `MutexGuard` is not `Send`. If you must hold a lock across `.await`, use `tokio::sync::Mutex`.
*   **Using `unwrap()` in Production Code**: Calling `.unwrap()` or `.expect()` on values that can fail at runtime. Use the `?` operator to propagate errors.
