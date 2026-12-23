# qris-gopay-merchant

QRIS GoPay Merchant payments for Indonesian apps: turn a merchant's static QRIS into a
per-payment dynamic code, match settled payments from GoPay Merchant history to
your open attempts, and keep the GoPay Merchant login and token cache in whatever
key-value store your project already has.

> **Unofficial integration.** This package is not affiliated with GoPay or
> Gojek. It relies on GoPay Merchant's private, undocumented endpoints and a
> browser-copied session token, so requests and response shapes can change
> without notice. There are no webhooks: settled payments are discovered by
> polling `history({ from, to })` and matching the result with
> `matchPayments`. Poll no faster than `POLL_THROTTLE_MS` (5 s), start each
> poll from your oldest unmatched attempt, and treat GoPay Merchant's login
> cooldown as part of the contract.

No runtime dependencies. Built for Bun (Node 18+ works for everything except
the tests).

## Use in a project

From another Bun project on disk:

```bash
cd path/to/your-app
bun add file:../qris-gopay-merchant
```

Or link it while working on both sides:

```bash
cd ../qris-gopay-merchant && bun link
cd ../your-app && bun link qris-gopay-merchant
```

The package exports TypeScript from `src/index.ts`; Bun and bundlers read it
directly.

## Quick start

```ts
import {
  createGopayMerchantClient,
  createMemoryStore,
  matchPayments,
  PAYMENT_TTL_MS,
  uniqueAmount,
} from "qris-gopay-merchant";

const gopayMerchant = createGopayMerchantClient({ store: createMemoryStore() }); // swap in your own store

gopayMerchant.saveConfig({
  email: "merchant@example.com",
  password: "secret",
  qris: "<static QRIS string>",
});

// Price Rp100.000 + a unique 001–999 suffix so the history can match by amount.
const amount = uniqueAmount(100_000, usedAmounts);
const qrString = gopayMerchant.dynamicQris(amount);
// -> show qrString as a QR code; expiresAt = now + PAYMENT_TTL_MS

// Later, on a poll: read history and match it to open attempts.
const payments = await gopayMerchant.history({ from: oldestAttempt, to: new Date() });
const matches = matchPayments(attempts, payments, new Date());
for (const { attemptId, payment, late } of matches) {
  // mark the attempt paid (or, when late, settle the voided attempt)
}
```

`qrisWithAmount(staticQris, amount)` is exported when you keep the QRIS string
yourself; it returns null for an invalid code, or use
`QrisCode.parse(staticQris)?.withAmount(amount)`.

## Store

The client keeps four keys in a sync key-value store — `gopay_merchant_account`,
`gopay_merchant_auth`, `gopay_merchant_login_retry`, `gopay_merchant_device`:

```ts
type GopayMerchantStore = {
  get(key: string): string | null | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
};
```

A SQLite table (drizzle / `bun:sqlite`), a JSON file or a Map all fit.
`createMemoryStore()` is provided for one process and for tests.

## Client

```ts
const gopayMerchant = createGopayMerchantClient({
  store,          // required
  fetch,          // optional, replaces global fetch (tests)
  curl: "curl",   // optional, replaces curl on PATH
});

gopayMerchant.setting()     // console view: configured, hasPassword, hasAuth, merchantId, retryAt, ...
gopayMerchant.saveConfig({ email, password?, qris }, updatedBy?) // blank password keeps the stored one
gopayMerchant.saveAuth({ token, merchantId })  // token copied from the GoPay Merchant browser session
gopayMerchant.testLogin({ email, password? })  // { merchantId, merchantName }; warms the cache on a match
gopayMerchant.history({ from, to })            // GoPay Merchant SettledPayment[] (amount in rupiah)
gopayMerchant.dynamicQris(amount)              // stored static QRIS with amount injected
```

`setting()` never returns the password or the bearer token; it reports
`hasPassword` and `hasAuth` instead.

Behaviour worth knowing:

- **Login runs through `curl -4`** with the body on stdin: GoPay Merchant can refuse
  Bun's TLS fingerprint, and credentials never appear in the process list. The
  merchant search and history calls use `fetch`.
- **The token is cached** in the store (`gopay_merchant_auth`) and reused until a
  credential change or a failed call. Saving only a new QRIS keeps it.
- **Failed logins record a cooldown** (`gopay_merchant_login_retry`): GoPay Merchant's stated
  window on "terlalu banyak permintaan", 30 s otherwise. `saveAuth` lifts it.
- **History tries Analytics first, then Journal** (including when Analytics
  answers with no rows); a 401 re-authenticates once and retries.
- **History amounts arrive in sen** and are divided by 100, rounded to rupiah.
- **A manual token** must be the full multi-segment `access_token` (two or more
  dots), not a header-only paste.
- Requests send the browser header set the GoPay Merchant portal uses, with one stable
  device id (`x-uniqueid`) kept across restarts.

## Matching

```ts
uniqueAmount(base, used, maxCode = 999)   // first base + 1..maxCode not in used, else null
expiredAttempts(attempts, now)            // open attempts past expiresAt: void these
openAttempts(attempts, now)               // open and unexpired
lateAttempts(attempts, now)               // void attempts created inside the last 24 h
matchAttempt(attempts, payment, now)      // { attempt, late } | null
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
- `matchPayments` skips transaction ids you already applied (any iterable: a
  `Set` or an array) and matches each attempt at most once.
- Unique suffixes stay reserved for 24 hours (`UNIQUE_WINDOW_MS`) so a late
  payment cannot collide with a fresh code; `POLL_THROTTLE_MS` (5 s) is the
  suggested gap between history polls.

## Errors

Every failure throws `QrisGopayMerchantError` with an HTTP-shaped `status` and a `code`
you map to your own error body:

| code                  | status | when                                                                           |
| --------------------- | ------ | ------------------------------------------------------------------------------ |
| `payment_unavailable` | 503    | QRIS or account not configured                                                 |
| `payment_failed`      | 502    | GoPay Merchant unreachable, login refused, cooldown active, history unreadable |
| `validation_failed`   | 400    | invalid QRIS, blank password, header-only token                                |

```ts
import { QrisGopayMerchantError } from "qris-gopay-merchant";

try {
  await gopayMerchant.history({ from, to });
} catch (error) {
  if (error instanceof QrisGopayMerchantError) {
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
