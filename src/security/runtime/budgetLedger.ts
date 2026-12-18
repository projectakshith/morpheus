export interface RuntimeBudget {
  requests: number;
  durationMs: number;
  dataBytes: number;
  concurrency: number;
  targets: number;
}

export type ReservationState = "reserved" | "committed" | "released";

export interface BudgetReservation {
  id: string;
  state: ReservationState;
  amount: RuntimeBudget;
  actual?: RuntimeBudget;
}

const FIELDS: ReadonlyArray<keyof RuntimeBudget> = [
  "requests", "durationMs", "dataBytes", "concurrency", "targets",
];

function copy(value: RuntimeBudget): RuntimeBudget {
  return { ...value };
}

function validate(value: RuntimeBudget, label: string): void {
  for (const field of FIELDS) {
    const amount = value[field];
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new Error(`${label}.${field} must be a non-negative safe integer.`);
    }
  }
}

function add(left: RuntimeBudget, right: RuntimeBudget): RuntimeBudget {
  return Object.fromEntries(FIELDS.map(field => [field, left[field] + right[field]])) as unknown as RuntimeBudget;
}

function subtract(left: RuntimeBudget, right: RuntimeBudget): RuntimeBudget {
  return Object.fromEntries(FIELDS.map(field => [field, left[field] - right[field]])) as unknown as RuntimeBudget;
}

function zero(): RuntimeBudget {
  return { requests: 0, durationMs: 0, dataBytes: 0, concurrency: 0, targets: 0 };
}

export class BudgetLedger {
  readonly #capacity: RuntimeBudget;
  #consumed: RuntimeBudget = zero();
  readonly #reservations = new Map<string, BudgetReservation>();

  constructor(capacity: RuntimeBudget) {
    validate(capacity, "capacity");
    this.#capacity = copy(capacity);
  }

  reserve(id: string, amount: RuntimeBudget): BudgetReservation {
    if (!id.trim()) throw new Error("Reservation id must not be empty.");
    if (this.#reservations.has(id)) throw new Error(`Budget reservation ${id} already exists.`);
    validate(amount, "reservation");
    const available = this.snapshot().available;
    for (const field of FIELDS) {
      if (amount[field] > available[field]) throw new Error(`Budget reservation exceeds available ${field}.`);
    }
    const reservation: BudgetReservation = { id, state: "reserved", amount: copy(amount) };
    this.#reservations.set(id, reservation);
    return structuredClone(reservation);
  }

  commit(id: string, actual: RuntimeBudget): BudgetReservation {
    validate(actual, "actual");
    const reservation = this.#reservations.get(id);
    if (!reservation || reservation.state !== "reserved") throw new Error(`Budget reservation ${id} is not reserved.`);
    for (const field of FIELDS) {
      if (actual[field] > reservation.amount[field]) throw new Error(`Actual ${field} exceeds reservation.`);
    }
    reservation.state = "committed";
    reservation.actual = copy(actual);
    // Concurrency is an in-flight capacity bound, not cumulative spend. Committing
    // a run retires its concurrency reservation without permanently charging it;
    // otherwise a couple of provider calls would exhaust the engagement's
    // concurrency allowance for the rest of the process.
    this.#consumed = add(this.#consumed, { ...actual, concurrency: 0 });
    return structuredClone(reservation);
  }

  release(id: string): BudgetReservation {
    const reservation = this.#reservations.get(id);
    if (!reservation || reservation.state !== "reserved") throw new Error(`Budget reservation ${id} is not reserved.`);
    reservation.state = "released";
    return structuredClone(reservation);
  }

  get(id: string): BudgetReservation | undefined {
    const reservation = this.#reservations.get(id);
    return reservation ? structuredClone(reservation) : undefined;
  }

  snapshot(): { capacity: RuntimeBudget; consumed: RuntimeBudget; reserved: RuntimeBudget; available: RuntimeBudget } {
    let reserved = zero();
    for (const reservation of this.#reservations.values()) {
      if (reservation.state === "reserved") reserved = add(reserved, reservation.amount);
    }
    return {
      capacity: copy(this.#capacity),
      consumed: copy(this.#consumed),
      reserved,
      available: subtract(subtract(this.#capacity, this.#consumed), reserved),
    };
  }
}
