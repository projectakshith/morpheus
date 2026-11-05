---
name: clean-code
description: Senior engineering principles, deep module architecture, and type-safe systems design
---

# Clean Code Rules & Architectural Engineering

Managing complexity is the fundamental challenge of software development. As codebases grow, complexity manifests in three destructive symptoms:
1. **Change Amplification**: A simple requirement change necessitates edits across multiple disparate files.
2. **Cognitive Load**: The mental overhead an engineer must retain to make a safe modification.
3. **Unknown Unknowns**: Ambiguity regarding which modules must be touched or which hidden side-effects might break downstream.

Senior engineering is **strategic, not tactical**. Tactical engineering prioritizes immediate convenience, creating shallow abstractions, hidden couplings, and technical debt. Strategic engineering treats codebase health as an asset, investing in deep modules, clear invariants, and minimal cognitive load.

---

## 1. Architectural Principles & Module Depth

### Deep Modules vs. Shallow Modules (John Ousterhout)
- **Deep Modules (Gold Standard)**: Provide a clean, minimal interface that hides massive internal complexity (e.g., Unix I/O: `open`, `read`, `write`, `close`). Callers only interact with a narrow surface area.
- **Shallow Modules (Anti-Pattern)**: Expose almost as much interface complexity as their implementation contains. Avoid creating one-line wrapper classes, passthrough delegators, and microscopic classes ("classitis") that simply relay calls without providing true abstraction.

### Information Hiding vs. Information Leakage
- Keep implementation details private. If an internal database schema, protocol frame, or data structure change requires altering caller signatures, information has leaked.
- Expose **what** an operation achieves, never **how** it is internally stored or executed.

### Define Errors Out of Existence
- Design interfaces so that edge cases are absorbed gracefully by normal control flow rather than throwing exceptions.
  - *Example*: Deleting a non-existent key in a cache should be an idempotent no-op, not a `KeyNotFoundError`.
  - *Example*: Substring or slicing operations should naturally clamp to bounds rather than throwing index exceptions.

---

## 2. Modular Architecture & Domain Folder Structure

### Screaming Architecture & Package-by-Feature (Robert C. Martin)
- **Architecture Must Scream Intent**: Looking at the directory tree should immediately reveal what the business does (e.g., `billing/`, `auth/`, `analytics/`), not merely what framework is used.
- **Package-by-Feature Over Package-by-Layer**:
  - **Anti-Pattern (Package-by-Layer)**: Dumping 50 controllers in `controllers/`, 50 models in `models/`, and 50 views in `views/`. Adding one feature requires touching 6 distant folders ("Shotgun Surgery").
  - **Senior Pattern (Package-by-Feature)**: Group by domain module. Place the entity, state machine, repository adapter, and focused tests in the same directory:
    ```text
    src/features/billing/
    ├── domain/            # Pure business entities & invariant rules
    │   └── subscription.ts
    ├── repository/        # Stripe/Postgres persistence adapter
    │   └── stripeAdapter.ts
    ├── usecases/          # Application orchestrators
    │   └── cancelSubscription.ts
    ├── tests/             # Focused integration and unit tests
    │   └── cancelSubscription.test.ts
    └── index.ts           # Public boundary barrel (exports ONLY what callers need)
    ```

### Bounded Contexts & Public Facades (Eric Evans — Domain-Driven Design)
- **High Cohesion, Loose Coupling**: Code that changes together stays together. Code that changes independently remains decoupled.
- **Public Barrels as Enforced Borders**: Each module should export a minimal public surface via an `index.ts`. External features must **never** deep-import private internal files (e.g., `import { helper } from '@/features/billing/internal/calc'`). Treat internal files as private implementation details.

### The Inward Dependency Rule (Hexagonal / Ports & Adapters)
- **Domain Independence**: Pure domain logic and business types must never import concrete infrastructure drivers (e.g. database drivers, HTTP clients, UI components).
- **Inward Flow**: Adapters and presentation layers depend inward on domain interfaces; domain logic depends on nothing external.

### Stack-Specific Folder Structure Standards

| Tech Stack | Canonical Directory Convention | Architectural Principle |
| :--- | :--- | :--- |
| **Next.js (App Router)** | `app/(routes)/`, `components/ui/`, `lib/`, `actions/` | Route groups `(feature)` isolate layouts; Server Actions live in `actions/` or feature folders. |
| **Python (FastAPI)** | `app/core/`, `app/api/v1/`, `app/models/`, `app/services/` | `core/` for config/database; `api/` for HTTP routing; `services/` for pure domain logic. |
| **Go** | `cmd/api/`, `internal/domain/`, `internal/usecase/`, `internal/adapter/` | Standard Go layout; `internal/` shields private packages; thin `cmd/` for runtime composition. |
| **Rust** | `crates/core-logic/`, `crates/storage/`, `crates/app-api/` | Cargo workspaces decouple compilation units; domain uses `thiserror`, binary uses `anyhow`. |
| **Node / TypeScript** | `src/core/`, `src/modules/<feature>/`, `src/infra/` | Modular vertical slices with explicit facade exports (`index.ts`). |

---

## 3. Refactoring & Legacy Code Discipline

### The Two Hats Rule (Martin Fowler)
- Strictly alternate between two distinct tasks:
  1. **The Refactoring Hat**: Restructure existing code to improve internal design, reduce cognitive load, or create seams. Observable behavior must remain identical. All tests must pass before and after.
  2. **The Feature/Fix Hat**: Introduce new functionality or correct an observable defect.
- **Never mix reasons for change**. Do not refactor surrounding architecture in the same commit or diff that introduces a bug fix.

### Legacy Code & Dependency Breaking (Michael Feathers)
- *Legacy code is simply code without tests.* When modifying untested or fragile code:
  - **Identify Change Points & Seams**: Locate an object, interface, or module boundary where test doubles can be introduced without modifying production code.
  - **Characterization Tests**: Before changing code, write tests that assert what the system *currently does* (even if flawed). This acts as a safety vise against unintended regressions.
  - **Sprout & Wrap Methods**:
    - *Sprout*: When adding new logic to an unwieldy legacy function, write the new logic as a pure, independently tested helper function and call it from the legacy body.
    - *Wrap*: Wrap existing methods in a new delegator or decorator to apply pre/post-conditions without expanding the original legacy body.

### Code Smells to Eliminate
- **Primitive Obsession**: Using raw primitives (`string`, `number`) for domain concepts (e.g. `userId`, `email`, `currency`).
- **Feature Envy**: A function querying data from another module more than its own; move the logic to the data owner.
- **Shotgun Surgery**: A single business change requiring edits across 10+ distinct files; consolidate that logic into a single cohesive module.

---

## 4. Type Systems & Invariant Enforcement

### Parse, Don't Validate (Alexis King)
- **Validation (Weak)**: Asking a boolean question (`isValid(input)`). It discards proof upon returning `true`, leaving data as an untyped primitive and forcing downstream code to re-validate defensively.
- **Parsing (Strong)**: Transforming untrusted boundary input into rich, structured domain types. Downstream code relies on the compiler's mathematical guarantee of correctness.

```typescript
// ANTI-PATTERN: Validation with primitive obsession
function processOrder(orderId: string, email: string) {
  if (!email.includes("@")) throw new Error("Invalid email");
  // Downstream functions must repeat this check or risk unvalidated strings
}

// SENIOR PATTERN: Parse at boundary into branded domain types
export type EmailAddress = string & { readonly __brand: unique symbol };

export function parseEmail(input: string): EmailAddress {
  const trimmed = input.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new Error(`Invalid email address format: "${input}"`);
  }
  return trimmed as EmailAddress;
}

function processOrder(orderId: OrderId, email: EmailAddress) {
  // Guaranteed valid by the type system; zero defensive checks needed
}
```

### Make Illegal States Unrepresentable
- Replace combinations of optional fields and boolean flags with **discriminated unions**.

```typescript
// ANTI-PATTERN: Unrepresentable invalid states are possible
interface AsyncRequest<T> {
  isLoading: boolean;
  isError: boolean;
  data?: T;
  error?: Error;
}
// Bug hazard: { isLoading: true, isError: true, data: ..., error: ... }

// SENIOR PATTERN: Discriminated union makes invalid states impossible
type AsyncState<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "success"; readonly data: T }
  | { readonly status: "error"; readonly error: Error };
```

### Exhaustive Pattern Matching
- Use TypeScript's `never` type to enforce that all variants of a tagged union are explicitly handled by compiler checks:

```typescript
function assertNever(x: never): never {
  throw new Error(`Unexpected object in exhaustive check: ${JSON.stringify(x)}`);
}

function renderState(state: AsyncState<UserData>): string {
  switch (state.status) {
    case "idle": return "Ready";
    case "loading": return "Loading...";
    case "success": return `Hello, ${state.data.name}`;
    case "error": return `Error: ${state.error.message}`;
    default: return assertNever(state); // Compile error if a variant is omitted
  }
}
```

---

## 5. State Management, Concurrency & Lifetimes

### Single Source of Truth & Explicit Ownership
- Every piece of mutable state must have exactly one identifiable owner.
- Never duplicate state across components or modules. Compute derived data on-the-fly or memoize it close to the owner.
- Keep state transitions deterministic. Prefer explicit state machines over ad-hoc boolean flags.

### Asynchronous Lifetimes & Resource Teardown
- Never spawn an asynchronous operation without an explicit cancellation mechanism.
- Always propagate `AbortSignal` through network requests, child processes, file streams, and long-running loops.
- Guarantee resource cleanup in `finally` blocks or via `using` (Explicit Resource Management):

```typescript
export async function fetchWithTimeout(url: string, timeoutMs: number, parentSignal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);

  const cleanupParent = parentSignal
    ? () => {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    : () => {};

  function onParentAbort() {
    controller.abort(parentSignal?.reason);
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      throw parentSignal.reason;
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    cleanupParent();
  }
}
```

---

## 6. Error Engineering & Observability

### Error Modeling Principles
- **Never swallow errors silently**: Never write empty `catch {}` blocks or log an error and continue as if it succeeded.
- **Preserve Error Chains**: Always link upstream errors using `{ cause }` to preserve full stack context:
  ```typescript
  try {
    await fs.promises.readFile(configPath, "utf-8");
  } catch (err) {
    throw new Error(`Failed to load configuration at "${configPath}"`, { cause: err });
  }
  ```
- **Distinguish Domain Errors from System Faults**:
  - *Domain Errors* (e.g., `UserNotFoundError`, `InvalidInputError`): Expected outcomes modeled as discriminated union values or typed results.
  - *System Faults* (e.g., `DiskFullError`, `NetworkTimeoutError`): Infrastructure failures that halt the current operation and bubble to recovery boundaries.

---

## 7. TypeScript in Morpheus

- **Strict Compiler Compliance**: No `any`, no untyped object dictionaries (`Record<string, any>`), and no unchecked type assertions (`as unknown as Target`).
- **Runtime Boundary Validation**: All external payloads (CLI input, environment variables, JSON files, tool responses, LLM outputs) must be validated at the boundary via schemas (e.g., Zod).
- **Ink & Terminal Output Discipline**:
  - Keep render components pure and free of side effects.
  - Never emit debugging `console.log` directly into `stdout` while an interactive Ink or TUI app is active; use dedicated loggers or `stderr`.
  - Preserve standard Unix exit codes: `0` for success, non-zero for specific error classifications.

---

## 8. Execution Checklist Before Any Commit

1. **Contract Check**: Is the observable behavior preserved or intentionally updated?
2. **Blast Radius**: Is the diff minimal, surgical, and free of accidental reformatting or unrelated changes?
3. **Seams & Invariants**: Are new types branded or discriminated? Are untrusted inputs parsed at the boundary?
4. **Lifecycle & Cleanup**: Are timeouts, event listeners, streams, and child processes cleaned up on cancellation or failure?
5. **Verification**: Has the narrowest relevant test or typecheck run and succeeded? Never claim a check passed without inspecting its output.
