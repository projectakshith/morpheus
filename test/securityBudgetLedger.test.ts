import test from "node:test";
import assert from "node:assert/strict";
import { BudgetLedger, type RuntimeBudget } from "../src/security/runtime/budgetLedger";

const capacity: RuntimeBudget = {
  requests: 100,
  durationMs: 60_000,
  dataBytes: 1_000_000,
  concurrency: 4,
  targets: 20,
};

test("budget reservations are atomic and release or commit exactly once", () => {
  const ledger = new BudgetLedger(capacity);
  const reservation = ledger.reserve("run-1", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 2, targets: 3 });
  assert.equal(reservation.state, "reserved");
  assert.equal(ledger.snapshot().available.requests, 90);
  assert.throws(() => ledger.reserve("run-1", reservation.amount), /already exists/);

  const committed = ledger.commit("run-1", { requests: 6, durationMs: 4_000, dataBytes: 800, concurrency: 1, targets: 3 });
  assert.equal(committed.state, "committed");
  assert.equal(ledger.snapshot().consumed.requests, 6);
  assert.equal(ledger.snapshot().available.requests, 94);
  assert.throws(() => ledger.commit("run-1", committed.actual!), /not reserved/);
});

test("committing a reservation retires concurrency without consuming it permanently", () => {
  const ledger = new BudgetLedger(capacity);
  ledger.reserve("run-1", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 2, targets: 3 });
  assert.equal(ledger.snapshot().available.concurrency, 2, "in-flight reservation still bounds concurrency");
  ledger.commit("run-1", { requests: 6, durationMs: 4_000, dataBytes: 800, concurrency: 2, targets: 3 });
  assert.equal(ledger.snapshot().consumed.concurrency, 0, "concurrency is not cumulative spend");
  assert.equal(ledger.snapshot().available.concurrency, 4, "committed concurrency is returned to the pool");
  ledger.reserve("run-2", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 4, targets: 3 });
  ledger.commit("run-2", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 4, targets: 3 });
  assert.equal(ledger.snapshot().available.concurrency, 4);
  assert.equal(ledger.snapshot().consumed.requests, 16, "other budgets still accumulate");
});

test("over-capacity and over-actual reservations are rejected without mutation", () => {
  const ledger = new BudgetLedger(capacity);
  const before = ledger.snapshot();
  assert.throws(() => ledger.reserve("too-large", { ...capacity, requests: 101 }), /requests/);
  assert.deepEqual(ledger.snapshot(), before);

  ledger.reserve("run-1", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 2, targets: 3 });
  assert.throws(() => ledger.commit("run-1", { requests: 11, durationMs: 5_000, dataBytes: 1000, concurrency: 2, targets: 3 }), /exceeds reservation/);
  assert.equal(ledger.get("run-1")?.state, "reserved");
});

test("release restores capacity and snapshots cannot mutate ledger state", () => {
  const ledger = new BudgetLedger(capacity);
  ledger.reserve("run-1", { requests: 10, durationMs: 5_000, dataBytes: 1000, concurrency: 2, targets: 3 });
  assert.equal(ledger.release("run-1").state, "released");
  assert.deepEqual(ledger.snapshot().available, capacity);
  assert.throws(() => ledger.release("run-1"), /not reserved/);

  const snapshot = ledger.snapshot();
  snapshot.available.requests = 0;
  assert.equal(ledger.snapshot().available.requests, 100);
});
