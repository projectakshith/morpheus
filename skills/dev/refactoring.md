---
name: refactoring
category: dev
description: Restructure code while preserving behavior
triggers: ["refactor", "refactoring", "modularize", "extract helper", "reorganize code"]
---

# Refactoring

Refactoring changes internal structure while preserving externally observable behavior. If behavior should change, identify that separately and keep the intended change reviewable.

## Establish what must stay the same

- Read the local agent instructions and inspect the repository status before editing. Preserve unrelated user work.
- Identify exported APIs, callers, CLI text and exit codes, persisted formats, event ordering, error behavior, and resource lifetimes affected by the proposed move.
- Read implementation and call sites, not just declarations. Find tests that cover those contracts and gaps where regressions could hide.
- Record a baseline using the narrowest existing tests/checks or a minimal manual case. Don’t rely on a broad test suite that has known unrelated failures.

## Choose the boundary

- Move code together when it shares ownership, state, a lifecycle, or a reason to change. Split it when the new module has a clear responsibility and usable interface.
- Extract a function for a meaningful operation, repeated logic, or a unit that can be tested independently—not just to satisfy a line-count preference.
- Keep data flow visible in function parameters and return values. Avoid turning a local function into a global service or adding mutable shared state without a real ownership need.
- Preserve names and signatures unless migration is part of the task. If a contract must change, update every caller, fixture, and user-facing doc in the same coherent change.
- Do not add indirection, wrappers, dependency injection, configuration, or generic frameworks unless they solve an evidenced problem.

## Make small behavior-preserving moves

1. Move one cohesive unit and update imports/callers.
2. Inspect the diff and resolve type errors before moving the next unit.
3. Keep each intermediate state buildable and understandable; don’t mix formatting sweeps with structural changes.
4. Preserve error messages, validation order, async sequencing, and cleanup semantics unless the requested result explicitly changes them.
5. Remove old code only after repository-wide references show it is unused. Check dynamic imports, registries, CLI wiring, generated manifests, and plugin discovery where relevant.

## Verify

- Run focused tests before and after the move. Add a regression test only if the preserved contract is not already protected and the test would catch a plausible break.
- Run the project typecheck/build needed to catch import, module-resolution, and packaging errors. For Morpheus, follow its package scripts and ESM conventions.
- Review the final diff for behavior changes hidden in a “refactor,” circular dependencies, duplicate implementations, dead exports, path case issues, and unrelated churn.
- Report the boundary that changed, preserved behavior, checks run, and any intentional follow-up migration.

## References

- [TypeScript Handbook: narrowing and control-flow analysis](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)
- [TypeScript compiler options](https://www.typescriptlang.org/tsconfig/)
