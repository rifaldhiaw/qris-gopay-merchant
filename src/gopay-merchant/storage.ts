import { randomUUID } from "node:crypto";

import type { GopayMerchantStore } from "../store";
import type { GopayMerchantConfig } from "./types";

const ACCOUNT_KEY = "gopay_merchant_account";
const AUTH_KEY = "gopay_merchant_auth";
const RETRY_KEY = "gopay_merchant_login_retry";
const DEVICE_KEY = "gopay_merchant_device";

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null ? (value as Json) : null;

/** A corrupt or hand-edited value reads as absent rather than breaking the client. */
const readRecord = (store: GopayMerchantStore, key: string): Json | null => {
  const raw = store.get(key);
  if (!raw) return null;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    // A corrupt value simply reads as empty and is overwritten on next save.
    return null;
  }
};

/** The stored login: the account plus who saved it and when. */
export type StoredAccount = {
  email?: string;
  password?: string;
  qris?: string;
  updatedAt: string | null;
  updatedBy: string | null;
};

/** The cached GoPay Merchant session: an access token and the merchant it belongs to. */
export type CachedAuth = { token: string; merchantId: string };

/** The login cooldown: GoPay Merchant refuses logins until `until` with `message`. */
export type Retry = { until: number; message: string };

export const readAccount = (store: GopayMerchantStore): StoredAccount => {
  const row = readRecord(store, ACCOUNT_KEY);
  if (!row) return { updatedAt: null, updatedBy: null };
  return {
    email: typeof row.email === "string" ? row.email : undefined,
    password: typeof row.password === "string" ? row.password : undefined,
    qris: typeof row.qris === "string" ? row.qris : undefined,
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : null,
    updatedBy: typeof row.updatedBy === "string" ? row.updatedBy : null,
  };
};

export const writeAccount = (
  store: GopayMerchantStore,
  account: GopayMerchantConfig,
  updatedBy: string | null,
): void => {
  store.set(
    ACCOUNT_KEY,
    JSON.stringify({
      email: account.email,
      password: account.password,
      qris: account.qris,
      updatedAt: new Date().toISOString(),
      updatedBy,
    }),
  );
};

export const readAuth = (store: GopayMerchantStore): CachedAuth | null => {
  const row = readRecord(store, AUTH_KEY);
  if (row && typeof row.token === "string" && typeof row.merchantId === "string")
    return { token: row.token, merchantId: row.merchantId };
  return null;
};

export const writeAuth = (store: GopayMerchantStore, auth: CachedAuth): void => {
  store.set(AUTH_KEY, JSON.stringify(auth));
};

export const clearAuth = (store: GopayMerchantStore): void => {
  store.delete(AUTH_KEY);
};

export const readRetry = (store: GopayMerchantStore): Retry | null => {
  const row = readRecord(store, RETRY_KEY);
  if (row && typeof row.until === "number" && typeof row.message === "string")
    return { until: row.until, message: row.message };
  return null;
};

/** Records a failed login: GoPay Merchant's stated window on "terlalu banyak", 30 s otherwise. */
export const writeRetry = (
  store: GopayMerchantStore,
  message: string,
  now = Date.now(),
): void => {
  let delay = 30_000;
  if (message.includes("terlalu banyak")) {
    const minutes = Number(/(\d+)\s*menit/i.exec(message)?.[1] ?? 15);
    delay = Math.max(1, minutes) * 60_000;
  }
  store.set(RETRY_KEY, JSON.stringify({ until: now + delay, message }));
};

export const clearRetry = (store: GopayMerchantStore): void => {
  store.delete(RETRY_KEY);
};

/** One browser-style device id kept across restarts, like the portal's browser_id. */
export const deviceUniqueId = (store: GopayMerchantStore): string => {
  const row = readRecord(store, DEVICE_KEY);
  if (row && typeof row.uniqueId === "string" && row.uniqueId.length > 0)
    return row.uniqueId;
  const uniqueId = randomUUID();
  store.set(DEVICE_KEY, JSON.stringify({ uniqueId }));
  return uniqueId;
};
