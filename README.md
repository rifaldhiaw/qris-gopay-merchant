# qris-gobiz

QRIS GoBiz payments for Indonesian apps: turn a merchant's static QRIS into a
per-payment dynamic code, match settled payments from GoBiz merchant history to
your open attempts, and keep the GoBiz login and token cache in whatever
key-value store your project already has.

No runtime dependencies. Built for Bun (Node 18+ works for everything except
the tests).

## Use in a project

From another Bun project on disk:

```bash
cd path/to/your-app
bun add file:../qris-gobiz
```

Or link it while working on both sides:

```bash
cd ../qris-gobiz && bun link
cd ../your-app && bun link qris-gobiz
```

The package exports TypeScript from `src/index.ts`; Bun and bundlers read it
directly.

## Quick start

```ts
import {
  createGobizClient,
  createMemoryStore,
  dynamicQris,
  matchPayments,
  PAYMENT_TTL_MS,
  uniqueAmount,
} from "qris-gobiz";

const gobiz = createGobizClient({ store: createMemoryStore() }); // swap in your own store

gobiz.saveConfig({
  email: "merchant@example.com",
  password: "secret",
  qris: "<static QRIS string>",
});

// Price Rp100.000 + a unique 001–999 suffix so the history can match by amount.
const amount = uniqueAmount(100_000, usedAmounts);
const qrString = gobiz.dynamicQris(amount);
// -> show qrString as a QR code; expiresAt = now + PAYMENT_TTL_MS

// Later, on a poll: read history and match it to open attempts.
const payments = await gobiz.history({ from: oldestAttempt, to: new Date() });
const matches = matchPayments(attempts, payments, new Date());
for (const { attemptId, payment, late } of matches) {
  // mark the attempt paid (or, when late, settle the voided attempt)
}
```

`dynamicQris(staticQris, amount)` is also exported standalone when you keep the
QRIS string yourself.

## Store

The client keeps four keys in a sync key-value store — `gobiz_account`,
`gobiz_auth`, `gobiz_login_retry`, `gobiz_device`:

```ts
type GobizStore = {
  get(key: string): string | null | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
};
```

A SQLite table (drizzle / `bun:sqlite`), a JSON file or a Map all fit.
`createMemoryStore()` is provided for one process and for tests.

## Client

```ts
const gobiz = createGobizClient({
  store,          // required
  fetch,          // optional, replaces global fetch (tests)
  curl: "curl",   // optional, replaces curl on PATH
});

gobiz.config()      // { email?, password?, qris? }
gobiz.configured()  // email, password and qris all saved
gobiz.setting()     // console view: configured, hasPassword, retryAt, authToken, merchantId, ...
gobiz.saveConfig({ email, password?, qris }, updatedBy?) // blank password keeps the stored one
gobiz.saveAuth({ token, merchantId })  // token copied from the GoBiz browser session
gobiz.testLogin({ email, password? })  // check without saving; warms the cache on a match
gobiz.history({ from, to })            // settled GobizTransaction[] (amount in rupiah)
gobiz.dynamicQris(amount)              // stored static QRIS with amount injected
```

Behaviour worth knowing:

- **Login runs through `curl -4`** with the body on stdin: GoBiz can refuse
  Bun's TLS fingerprint, and credentials never appear in the process list. The
  merchant search and history calls use `fetch`.
- **The token is cached** in the store (`gobiz_auth`) and reused until a
  credential change or a failed call. Saving only a new QRIS keeps it.
- **Failed logins record a cooldown** (`gobiz_login_retry`): GoBiz's stated
  window on "terlalu banyak permintaan", 30 s otherwise. `saveAuth` lifts it.
- **History tries Analytics first, then Journal** (including when Analytics
  answers with no rows); a 401 re-authenticates once and retries.
- **History amounts arrive in sen** and are divided by 100, rounded to rupiah.
- **A manual token** must be the full multi-segment `access_token` (two or more
  dots), not a header-only paste.
- Requests send the browser header set the GoBiz portal uses, with one stable
  device id (`x-uniqueid`) kept across restarts.

## Matching

```ts
uniqueAmount(base, used, maxCode = 999)   // first base + 1..maxCode not in used, else null
expiredAttempts(attempts, now)            // open attempts past expiresAt: void these
openAttempts(attempts, now)               // open and unexpired
lateAttempts(attempts, now)               // void attempts created inside the last 24 h
matchAttempt(attempts, payment, now)      // { attempt, late } | null
matchOpenAttempt(attempts, payment, now)  // open attempt or null
matchLateAttempt(attempts, payment, now)  // void attempt or null
matchPayments(attempts, payments, now, appliedTransactionIds?)
```

Rules (`src/matching.ts` owns them):

- A payment matches an attempt only on **exact amount**, and only when it lands
  no more than 2 minutes before the attempt was created (`MATCH_SKEW_MS`).
- An **open** attempt matches while it is still unexpired (`PAYMENT_TTL_MS` is
  15 minutes).
- A **late** payment settles a voided attempt created inside the last 24 hours,
  as long as the payment itself falls inside that same window
  (`LATE_WINDOW_MS`).
- `matchPayments` skips transaction ids you already applied and matches each
  attempt at most once.
- Unique suffixes stay reserved for 24 hours (`UNIQUE_WINDOW_MS`) so a late
  payment cannot collide with a fresh code; `POLL_THROTTLE_MS` (5 s) is the
  suggested gap between history polls.

## Errors

Every failure throws `QrisGobizError` with an HTTP-shaped `status` and a `code`
you map to your own error body:

| code                  | status | when                                                                  |
| --------------------- | ------ | --------------------------------------------------------------------- |
| `payment_unavailable` | 503    | QRIS or account not configured                                        |
| `payment_failed`      | 502    | GoBiz unreachable, login refused, cooldown active, history unreadable |
| `validation_failed`   | 400    | invalid QRIS, blank password, header-only token                       |

```ts
import { QrisGobizError } from "qris-gobiz";

try {
  await gobiz.history({ from, to });
} catch (error) {
  if (error instanceof QrisGobizError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }
  throw error;
}
```

## Checks

Bun 1.5's built-in tools; nothing to install beyond `bun-types`.

```bash
bun test           # unit tests, no network
bun fmt --check    # formatting check without writing
bun lint           # lint
bun check          # type check
bun run format     # bun fmt + bun lint --fix
bun run verify     # all four
```
