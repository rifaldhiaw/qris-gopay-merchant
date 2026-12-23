/** How long an open QRIS payment can be matched before it expires. */
export const PAYMENT_TTL_MS = 15 * 60 * 1000;
/** How long a used amount suffix stays reserved for another payment. */
export const UNIQUE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How long after it expires a late settlement still matches its attempt. */
export const LATE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How early a payment may arrive before the attempt it settles was created. */
export const MATCH_SKEW_MS = 2 * 60 * 1000;
/** Minimum gap between GoPay Merchant history requests while polling. */
export const POLL_THROTTLE_MS = 5 * 1000;
/** The highest suffix added to the base price for a unique amount. */
export const UNIQUE_CODE_MAX = 999;

/** One QRIS payment attempt a till is waiting on. */
export type PaymentAttempt = {
  id: string;
  amount: number;
  createdAt: Date;
  expiresAt: Date | null;
  /** Open while waiting; void once expired or replaced; paid once settled. */
  status: "open" | "void" | "paid";
};

/** One settled QRIS payment read from GoPay Merchant history. */
export type SettledPayment = {
  transactionId: string;
  amount: number;
  at: Date;
};

/** The attempt a settled payment covers. */
export type PaymentMatch = {
  attemptId: string;
  payment: SettledPayment;
  late: boolean;
};

/** The first base + 1..maxCode amount no used amount holds, or null when all are taken. */
export function uniqueAmount(
  base: number,
  used: Iterable<number>,
  maxCode = UNIQUE_CODE_MAX,
): number | null {
  const taken = new Set(used);
  for (let code = 1; code <= maxCode; code++) {
    if (!taken.has(base + code)) return base + code;
  }
  return null;
}

/** Open attempts still inside their expiry: the ones a payment can settle now. */
export function openAttempts(
  attempts: readonly PaymentAttempt[],
  now: Date,
): PaymentAttempt[] {
  return attempts.filter(
    (attempt) =>
      attempt.status === "open" &&
      (attempt.expiresAt === null || attempt.expiresAt > now),
  );
}

/** Open attempts past their expiry; the host voids these and matches them late. */
export function expiredAttempts(
  attempts: readonly PaymentAttempt[],
  now: Date,
): PaymentAttempt[] {
  return attempts.filter(
    (attempt) =>
      attempt.status === "open" && attempt.expiresAt !== null && attempt.expiresAt <= now,
  );
}

/** Void attempts still inside the 24-hour late window. */
export function lateAttempts(
  attempts: readonly PaymentAttempt[],
  now: Date,
): PaymentAttempt[] {
  const since = now.getTime() - LATE_WINDOW_MS;
  return attempts.filter(
    (attempt) => attempt.status === "void" && attempt.createdAt.getTime() >= since,
  );
}

const fitsOpen = (attempt: PaymentAttempt, payment: SettledPayment): boolean =>
  attempt.amount === payment.amount &&
  payment.at.getTime() >= attempt.createdAt.getTime() - MATCH_SKEW_MS;

const fitsLate = (attempt: PaymentAttempt, payment: SettledPayment): boolean =>
  attempt.amount === payment.amount &&
  payment.at.getTime() >= attempt.createdAt.getTime() - MATCH_SKEW_MS &&
  payment.at.getTime() <= attempt.createdAt.getTime() + LATE_WINDOW_MS;

/** The open attempt a settled payment covers: exact amount, paid at or after the code. */
function matchOpenAttempt(
  attempts: readonly PaymentAttempt[],
  payment: SettledPayment,
  now: Date,
): PaymentAttempt | null {
  return (
    openAttempts(attempts, now).find((attempt) => fitsOpen(attempt, payment)) ?? null
  );
}

/** The expired attempt a late payment covers, inside the same 24-hour window. */
function matchLateAttempt(
  attempts: readonly PaymentAttempt[],
  payment: SettledPayment,
  now: Date,
): PaymentAttempt | null {
  return (
    lateAttempts(attempts, now).find((attempt) => fitsLate(attempt, payment)) ?? null
  );
}

/** The attempt one settled payment covers: an open one first, then a late one. */
export function matchAttempt(
  attempts: readonly PaymentAttempt[],
  payment: SettledPayment,
  now: Date,
): { attempt: PaymentAttempt; late: boolean } | null {
  const open = matchOpenAttempt(attempts, payment, now);
  if (open) return { attempt: open, late: false };
  const late = matchLateAttempt(attempts, payment, now);
  return late ? { attempt: late, late: true } : null;
}

/**
 * Pairs settled payments with the attempts they cover. A transaction id the
 * host already applied is skipped (pass any iterable), and each attempt
 * matches at most once.
 */
export function matchPayments(
  attempts: readonly PaymentAttempt[],
  payments: readonly SettledPayment[],
  now: Date,
  appliedTransactionIds: Iterable<string> = [],
): PaymentMatch[] {
  const applied = new Set(appliedTransactionIds);
  const open = openAttempts(attempts, now);
  const late = lateAttempts(attempts, now);
  const claimed = new Set<string>();
  const matches: PaymentMatch[] = [];
  for (const payment of payments) {
    if (applied.has(payment.transactionId)) continue;
    const active = open.find(
      (attempt) => !claimed.has(attempt.id) && fitsOpen(attempt, payment),
    );
    if (active) {
      claimed.add(active.id);
      matches.push({ attemptId: active.id, payment, late: false });
      continue;
    }
    const expired = late.find(
      (attempt) => !claimed.has(attempt.id) && fitsLate(attempt, payment),
    );
    if (expired) {
      claimed.add(expired.id);
      matches.push({ attemptId: expired.id, payment, late: true });
    }
  }
  return matches;
}
