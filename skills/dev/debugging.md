---
name: debugging
category: dev
description: Scientific root-cause analysis, defect isolation, and failure verification
triggers: ["debug", "debugging", "bug", "crash", "exception", "failing test", "stack trace", "memory leak", "race condition"]
---

# Scientific Debugging & Root Cause Isolation

Debugging is not a game of intuition, guesswork, or trial-and-error editing. It is the rigorous application of the **scientific method** to isolate the earliest divergence between program state and its contract.

---

## 1. The 6-Stage Scientific Debugging Protocol

```
  ┌────────────────────────────────────────────────────────┐
  │ 1. REPRODUCE                                           │
  │    Create a deterministic, minimal reproduction case.  │
  └──────────────────────────┬─────────────────────────────┘
                             ▼
  ┌────────────────────────────────────────────────────────┐
  │ 2. ISOLATE                                             │
  │    Binary search the problem space (Delta Debugging).  │
  └──────────────────────────┬─────────────────────────────┘
                             ▼
  ┌────────────────────────────────────────────────────────┐
  │ 3. HYPOTHESIZE                                         │
  │    Formulate a falsifiable theory of the broken rule.  │
  └──────────────────────────┬─────────────────────────────┘
                             ▼
  ┌────────────────────────────────────────────────────────┐
  │ 4. TEST THE HYPOTHESIS                                 │
  │    Design an experiment to prove or disprove it.       │
  └──────────────────────────┬─────────────────────────────┘
                             ▼
  ┌────────────────────────────────────────────────────────┐
  │ 5. SURGICAL FIX                                        │
  │    Fix the earliest responsible layer. Zero collateral.│
  └──────────────────────────┬─────────────────────────────┘
                             ▼
  ┌────────────────────────────────────────────────────────┐
  │ 6. GUARD WITH REGRESSION TEST                          │
  │    Lock the fix in CI so the bug can never recur.      │
  └────────────────────────────────────────────────────────┘
```

---

## 2. Advanced Debugging Techniques

### Delta Debugging & State Tracing
- **Delta Debugging**: Systematically reduce the failing input to its smallest reproducible unit. If a 10MB JSON file crashes the parser, bisect the payload repeatedly until the exact 3-line syntax trigger is isolated.
- **Trace the Invariant Divergence**:
  - Map the pipeline: *Ingest $\to$ Parse $\to$ Validate $\to$ Transform $\to$ State Mutation $\to$ Output*.
  - Inspect state at each transition. Do not start at the crash point; identify the earliest layer where invalid state entered the system.

### Debugging Race Conditions & Asynchronous Pitfalls
Asynchronous bugs (data races, out-of-order execution, dangling promises) rarely manifest in simple sequential tests.

1. **Races & Stale Results**:
   - *Symptom*: Rapid user typing or searches result in older responses overwriting newer ones.
   - *Fix*: Use cancellation tokens (`AbortController`) to abort superseded requests, or tag each request with a monotonic sequence ID and discard stale resolutions.
2. **Event Loop Starvation & Microtask Queues**:
   - Check if heavy synchronous computation blocks Node's event loop, starving timers and I/O. Use `setImmediate()` or worker threads to break up large CPU tasks.
3. **Unhandled Promise Rejections & Uncaught Exceptions**:
   - Inspect top-level process event listeners: `process.on('unhandledRejection')` and `process.on('uncaughtException')`. Ensure errors carry informative contexts and stack traces.

### Memory Leaks & Retained References
- **Common Node/V8 Leak Sources**:
  - Event listeners added repeatedly in loops without `removeListener()`.
  - Global caches/maps that grow unbounded without TTL or LRU eviction policies.
  - Closures retaining large parent scope contexts unnecessarily.
- **Profiling Protocol**:
  - Capture heap snapshots (`v8.writeHeapSnapshot()` or Chrome DevTools Node inspector).
  - Compare two heap snapshots before and after the operation. Inspect the **Delta (Allocations)** and look for growing constructor counts.

---

## 3. Tooling & Observability Without Code Distortion

### Non-Invasive Instrumentation
- Avoid scattering `console.log` statements that change async timing or distort stdout output in TUI applications.
- Use Node's built-in `diagnostics_channel` or debug loggers:
  ```typescript
  import util from "node:util";
  const debug = util.debuglog("morpheus:session");
  debug("Session initialized with config: %O", config);
  ```
- Run with `NODE_DEBUG=morpheus:session` only when diagnosing specific subsystems.

### Inspecting Core Dumps & Node Stack Traces
- Run Node with `--trace-uncaught` and `--trace-warnings` to expose where unhandled promises originate.
- For deep call stacks that truncate, set `Error.stackTraceLimit = 50;` in development diagnostics.

---

## 4. The Regression Guard Mandate

- **No Bug Fix is Complete Without a Test**:
  - Writing code that fixes a bug without adding a test is incomplete engineering.
  - A regression test must:
    1. Fail on the codebase **before** your fix is applied (proves reproduction fidelity).
    2. Pass on the codebase **after** your fix is applied.
    3. Run fast, offline, and deterministically in CI.
- **Audit Adjacent Code**:
  - If a bug was caused by an off-by-one error or an unhandled null edge case in `parserA.ts`, inspect `parserB.ts` and `parserC.ts` to see if the same flawed assumption was copied elsewhere.
