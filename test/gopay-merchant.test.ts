import { describe, expect, test } from "bun:test";

import { QrisGopayMerchantError } from "../src/errors";
import { createGopayMerchantClient } from "../src/gopay-merchant/client";
import { toTransaction } from "../src/gopay-merchant/history";
import { createMemoryStore } from "../src/store";

const STATIC_QRIS =
  "00020101021126180016ID.CO.QRIS.WWW5204581253033605802ID5909KASIR POP6007JAKARTA61051011062070503***630438F3";
const SESSION_TOKEN = "eyJhbGciOiJkaXIifQ..a.b.c";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const fakeFetch = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) => {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push(url);
    return await handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
};

describe("GoPay Merchant client", () => {
  test("the account save validates the QRIS and keeps the stored password", () => {
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store });
    expect(client.setting().configured).toBe(false);

    expect(() =>
      client.saveConfig({ email: "merchant@test.local", password: "secret", qris: "x" }),
    ).toThrow(QrisGopayMerchantError);

    const saved = client.saveConfig({
      email: "merchant@test.local",
      password: "secret",
      qris: STATIC_QRIS,
    });
    expect(saved).toMatchObject({
      configured: true,
      email: "merchant@test.local",
      hasPassword: true,
      qris: STATIC_QRIS,
      retryAt: null,
    });
    expect(saved.updatedBy).toBeNull();
    expect(client.dynamicQris(100_123)).toStartWith("000201010212");
  });

  test("dynamicQris fails with payment_unavailable when no QRIS is saved", () => {
    const client = createGopayMerchantClient({ store: createMemoryStore() });
    let error: unknown;
    try {
      client.dynamicQris(100_123);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ status: 503, code: "payment_unavailable" });
  });

  test("a QRIS-only save keeps the cached session and a credential change drops it", () => {
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store });
    client.saveConfig({
      email: "merchant@test.local",
      password: "secret",
      qris: STATIC_QRIS,
    });
    client.saveAuth({ token: SESSION_TOKEN, merchantId: "M-1" });

    const kept = client.saveConfig({
      email: "merchant@test.local",
      password: "",
      qris: STATIC_QRIS,
    });
    expect(kept.hasAuth).toBe(true);
    expect(kept.merchantId).toBe("M-1");
    expect(kept).not.toHaveProperty("authToken");

    const changed = client.saveConfig({
      email: "merchant@test.local",
      password: "new-secret",
      qris: STATIC_QRIS,
    });
    expect(changed.hasAuth).toBe(false);
    expect(changed.merchantId).toBeNull();
  });

  test("a manual session lifts the login cooldown and a header-only token is refused", () => {
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store });
    store.set(
      "gopay_merchant_login_retry",
      JSON.stringify({
        until: Date.now() + 60_000,
        message: "Login GoPay Merchant gagal: jeda.",
      }),
    );
    expect(client.setting().retryAt).not.toBeNull();

    expect(() =>
      client.saveAuth({ token: "eyJhbGciOiJkaXIifQ", merchantId: "M-1" }),
    ).toThrow(QrisGopayMerchantError);

    const saved = client.saveAuth({ token: SESSION_TOKEN, merchantId: "M-1" });
    expect(saved).toMatchObject({
      hasAuth: true,
      merchantId: "M-1",
      retryAt: null,
    });
    expect(saved).not.toHaveProperty("authToken");
  });

  test("the login check needs a password and honours the cooldown", async () => {
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store });
    await expect(
      client.testLogin({ email: "merchant@test.local" }),
    ).rejects.toMatchObject({
      status: 400,
      code: "validation_failed",
    });

    store.set(
      "gopay_merchant_login_retry",
      JSON.stringify({
        until: Date.now() + 60_000,
        message: "Login GoPay Merchant gagal: jeda.",
      }),
    );
    await expect(
      client.testLogin({ email: "merchant@test.local", password: "secret" }),
    ).rejects.toMatchObject({
      status: 502,
      code: "payment_failed",
      message: "Login GoPay Merchant gagal: jeda.",
    });
  });

  test("history reads analytics rows and falls back to the journal when empty", async () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-01-03T00:00:00.000Z");
    const row = {
      transaction_id: "tx-1",
      real_gross_amount: 100123,
      status: "settlement",
      payment_type: "qris",
      transaction_time: "2026-01-02T03:04:05.000Z",
    };

    const analytics = fakeFetch(() => json({ transactions: [row] }));
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store, fetch: analytics.fetchImpl });
    client.saveAuth({ token: SESSION_TOKEN, merchantId: "M-1" });
    expect(await client.history({ from, to })).toEqual([
      {
        transactionId: "tx-1",
        amount: 1001,
        at: new Date("2026-01-02T03:04:05.000Z"),
      },
    ]);
    expect(analytics.calls[0]).toContain("merchant_ids=M-1");

    const journal = fakeFetch((url) => {
      if (url.includes("merchant-analytics")) return json({ transactions: [] });
      return json({
        data: [
          {
            id: "j-1",
            metadata: {
              transaction: {
                id: "tx-2",
                gross_amount: 50050,
                status: "settlement",
                payment_type: "qris",
                time: "2026-01-02T05:00:00.000Z",
              },
            },
          },
        ],
      });
    });
    const fallback = createGopayMerchantClient({ store, fetch: journal.fetchImpl });
    expect(await fallback.history({ from, to })).toEqual([
      {
        transactionId: "tx-2",
        amount: 501,
        at: new Date("2026-01-02T05:00:00.000Z"),
      },
    ]);
    expect(journal.calls.some((url) => url.includes("/journals/search"))).toBe(true);
  });

  test("an unreadable journal fails with payment_failed", async () => {
    const { fetchImpl } = fakeFetch((url) =>
      url.includes("merchant-analytics") ? json({ transactions: [] }) : json({}, 500),
    );
    const store = createMemoryStore();
    const client = createGopayMerchantClient({ store, fetch: fetchImpl });
    client.saveAuth({ token: SESSION_TOKEN, merchantId: "M-1" });
    await expect(
      client.history({ from: new Date(0), to: new Date() }),
    ).rejects.toMatchObject({
      status: 502,
      code: "payment_failed",
      message: "Riwayat transaksi GoPay Merchant tidak dapat dibaca.",
    });
  });

  test("transactions convert sen to rupiah and skip refunds", () => {
    expect(
      toTransaction({
        transaction_id: "tx-1",
        real_gross_amount: 100100,
        status: "settlement",
        payment_type: "qris",
        transaction_time: "2026-01-02T03:04:05.000Z",
      }),
    ).toEqual({
      transactionId: "tx-1",
      amount: 1001,
      at: new Date("2026-01-02T03:04:05.000Z"),
    });
    expect(
      toTransaction({
        transaction_id: "tx-1",
        gross_amount: 100100,
        status: "refund",
        payment_type: "qris",
        transaction_time: "2026-01-02T03:04:05.000Z",
      }),
    ).toBeNull();
    expect(
      toTransaction({
        transaction_id: "tx-1",
        gross_amount: 0,
        status: "settlement",
        payment_type: "qris",
        transaction_time: "2026-01-02T03:04:05.000Z",
      }),
    ).toBeNull();
  });
});
