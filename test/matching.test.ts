import { describe, expect, test } from "bun:test";

import {
  expiredAttempts,
  MATCH_SKEW_MS,
  matchAttempt,
  matchPayments,
  type PaymentAttempt,
  type SettledPayment,
  uniqueAmount,
} from "../src/matching";

const NOW = new Date("2026-01-02T10:00:00.000Z");
const ISSUED = new Date("2026-01-02T09:50:00.000Z");

const attempt = (overrides: Partial<PaymentAttempt> = {}): PaymentAttempt => ({
  id: "a-1",
  amount: 100123,
  createdAt: ISSUED,
  expiresAt: new Date(ISSUED.getTime() + 15 * 60_000),
  status: "open",
  ...overrides,
});

const payment = (overrides: Partial<SettledPayment> = {}): SettledPayment => ({
  transactionId: "tx-1",
  amount: 100123,
  at: new Date(ISSUED.getTime() + 5 * 60_000),
  ...overrides,
});

describe("payment matching", () => {
  test("allocates the first free amount suffix and reports exhaustion", () => {
    expect(uniqueAmount(100_000, [])).toBe(100_001);
    expect(uniqueAmount(100_000, [100_000, 100_001, 100_002])).toBe(100_003);
    expect(uniqueAmount(100_000, [100_001, 100_002], 2)).toBeNull();
  });

  test("an open attempt matches by exact amount inside the skew window", () => {
    expect(matchAttempt([attempt()], payment(), NOW)).toMatchObject({ late: false });
    expect(matchAttempt([attempt()], payment({ amount: 100_124 }), NOW)).toBeNull();
    const early = new Date(ISSUED.getTime() - Math.floor(MATCH_SKEW_MS / 2));
    expect(matchAttempt([attempt()], payment({ at: early }), NOW)).not.toBeNull();
    const tooEarly = new Date(ISSUED.getTime() - MATCH_SKEW_MS - 1);
    expect(matchAttempt([attempt()], payment({ at: tooEarly }), NOW)).toBeNull();
  });

  test("an expired attempt is voided and matched late inside its 24-hour window", () => {
    const expiredAt = new Date(NOW.getTime() - 60_000);
    const expired = attempt({ expiresAt: expiredAt });
    expect(expiredAttempts([expired], NOW).map((row) => row.id)).toEqual(["a-1"]);
    expect(matchAttempt([expired], payment(), NOW)).toBeNull();

    const late = attempt({ status: "void", expiresAt: expiredAt });
    expect(matchAttempt([late], payment(), NOW)).toEqual({ attempt: late, late: true });

    const old = attempt({
      status: "void",
      createdAt: new Date("2026-01-01T11:00:00.000Z"),
      expiresAt: new Date("2026-01-01T11:15:00.000Z"),
    });
    expect(
      matchAttempt([old], payment({ at: new Date("2026-01-02T11:00:00.001Z") }), NOW),
    ).toBeNull();
    expect(
      matchAttempt([old], payment({ at: new Date("2026-01-02T10:59:00.000Z") }), NOW),
    ).not.toBeNull();
  });

  test("pairs each history payment once and skips applied transactions", () => {
    const attempts = [attempt({ id: "a-1" }), attempt({ id: "a-2" })];
    const payments = [
      payment({ transactionId: "tx-1" }),
      payment({ transactionId: "tx-2" }),
    ];
    const matches = matchPayments(attempts, payments, NOW);
    expect(matches.map((row) => `${row.attemptId}:${row.payment.transactionId}`)).toEqual(
      ["a-1:tx-1", "a-2:tx-2"],
    );
    expect(matchPayments(attempts, payments, NOW, new Set(["tx-1"]))).toHaveLength(1);
    expect(matchPayments(attempts, payments, NOW, ["tx-1"])).toHaveLength(1);
    expect(matchPayments([attempt({ id: "a-1" })], payments, NOW)).toHaveLength(1);
  });
});
