---
name: benchmark
category: research
description: Measuring runtime, memory, throughput, and latency with statistical rigor
triggers: ["benchmark code", "performance benchmark", "measure latency", "profile memory", "compare throughput", "flamegraph", "cpu profile"]
---

# Performance Benchmarking, Memory Profiling & Runtime Analysis

A benchmark is an empirical experiment designed to test a hypothesis regarding latency, throughput, or memory allocation. Sloppy benchmarking yields misleading numbers driven by compiler optimizations, background noise, or garbage collection spikes.

---

## 1. The Realities of V8 & JIT Compilation

Modern JavaScript engines (V8, JavaScriptCore) are adaptive multi-tier JIT compilers:
```
  [Source Code] ──> [Ignition Bytecode] ──> [Sparkplug] ──> [Maglev] ──> [TurboFan Optimized Code]
                                                                                │
                                           [De-optimization: Type Changed!] ───┘
```

### Critical Benchmarking Pitfalls
1. **Dead Code Elimination**:
   - If a benchmark runs an operation in a loop but never consumes or returns the result, TurboFan will recognize that the calculation has no observable side-effects and eliminate the entire loop:
     ```typescript
     // ANTI-PATTERN: Compiler optimizes away the entire loop!
     for (let i = 0; i < 1_000_000; i++) {
       calculateHash(data); // Result discarded; loop takes 0ms
     }

     // SENIOR PATTERN: Accumulate or escape the result to prevent elimination
     let sink = 0;
     for (let i = 0; i < 1_000_000; i++) {
       sink ^= calculateHash(data);
     }
     if (sink === 42) console.log(sink); // Forces evaluation
     ```
2. **Warm-Up Phase**:
   - The first hundreds of iterations run in interpreted bytecode or unoptimized baseline tiers. Always run a warm-up phase (e.g., 5,000 iterations) to allow TurboFan to optimize hot paths before collecting timing samples.
3. **Monomorphic vs. Megamorphic Call Sites**:
   - V8 optimizes function calls when object shapes ("hidden classes" / shapes) remain identical (monomorphic). If benchmark fixtures pass varying object structures, the function falls back to slower megamorphic dispatch.

---

## 2. Statistical Distributions Over Averages

### The Fallacy of the Mean
- The arithmetic mean (average) hides outliers and tail latencies. In networked systems and real-time UIs, user satisfaction is determined by **tail latency (p95, p99)**, not the average.
- Always report:
  - **Sample Count ($N$)**: Minimum 30–100 runs.
  - **Median ($p50$)**: Typical user experience.
  - **$p95$ and $p99$**: Tail latency experienced under load or GC pauses.
  - **Interquartile Range (IQR)**: Measure of statistical dispersion.

```
       [ p50 (Median) ]              [ p95 ]     [ p99 (Tail) ]
  ────────────┼─────────────────────────┼──────────────┼──────────> Latency (ms)
         Typical run                 Slow outliers   GC pause / network hitch
```

---

## 3. Memory & Garbage Collection Profiling

CPU execution time is often dominated by memory churn and garbage collection pauses.

### Measuring Memory Footprint in Node.js
```typescript
export function measureMemoryDelta<T>(fn: () => T): { result: T; heapUsedDeltaMb: number } {
  // Force GC if running with node --expose-gc
  if (global.gc) global.gc();

  const memBefore = process.memoryUsage().heapUsed;
  const result = fn();
  const memAfter = process.memoryUsage().heapUsed;

  return {
    result,
    heapUsedDeltaMb: (memAfter - memBefore) / 1024 / 1024,
  };
}
```

### Auditing GC Pauses:
- Run Node with `--trace-gc` or `--trace-gc-verbose` to observe:
  - **Scavenge (Minor GC)**: Fast, cleans the young generation.
  - **Mark-Sweep-Compact (Major GC)**: Stop-the-world pauses that stall the event loop when the old generation fills up.

---

## 4. Flamegraphs & CPU Profiling

When an operation is slow, do not guess which line is responsible; generate a **Flamegraph**:

1. **Record V8 CPU Profile**:
   ```bash
   node --prof app.js
   node --prof-process isolate-0x...-v8.log > processed-profile.txt
   ```
2. **Interpreting Flamegraphs**:
   - **X-axis**: Alphabetical or chronological stack frame distribution.
   - **Y-axis**: Call stack depth.
   - **Width of a block**: Total CPU time spent inside that function. Look for wide "plateaus" at the top of the graph—those are the hot bottleneck loops consuming CPU cycles.
