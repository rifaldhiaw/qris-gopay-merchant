import { randomUUID } from "node:crypto";

import type { GobizStore } from "../store";
import type { GobizConfig } from "./types";

const ACCOUNT_KEY = "gobiz_account";
const AUTH_KEY = "gobiz_auth";
const RETRY_KEY = "gobiz_login_retry";
const DEVICE_KEY = "gobiz_device";

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null ? (value as Json) : null;

/** A corrupt or hand-edited value reads as absent rather than breaking the client. */
const readRecord = (store: GobizStore, key: string): Json | null => {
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

/** The cached GoBiz session: an access token and the merchant it belongs to. */
export type CachedAuth = { token: string; merchantId: string };

/** The login cooldown: GoBiz refuses logins until `until` with `message`. */
export type Retry = { until: number; message: string };

export const readAccount = (store: GobizStore): StoredAccount => {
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
  store: GobizStore,
  account: GobizConfig,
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

export const readAuth = (store: GobizStore): CachedAuth | null => {
  const row = readRecord(store, AUTH_KEY);
  if (row && typeof row.token === "string" && typeof row.merchantId === "string")
    return { token: row.token, merchantId: row.merchantId };
  return null;
};

export const writeAuth = (store: GobizStore, auth: CachedAuth): void => {
  store.set(AUTH_KEY, JSON.stringify(auth));
};

export const clearAuth = (store: GobizStore): void => {
  store.delete(AUTH_KEY);
};

export const readRetry = (store: GobizStore): Retry | null => {
  const row = readRecord(store, RETRY_KEY);
  if (row && typeof row.until === "number" && typeof row.message === "string")
    return { until: row.until, message: row.message };
  return null;
};

/** Records a failed login: GoBiz's stated window on "terlalu banyak", 30 s otherwise. */
export const writeRetry = (
  store: GobizStore,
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

export const clearRetry = (store: GobizStore): void => {
  store.delete(RETRY_KEY);
};

/** One browser-style device id kept across restarts, like the portal's browser_id. */
export const deviceUniqueId = (store: GobizStore): string => {
  const row = readRecord(store, DEVICE_KEY);
  if (row && typeof row.uniqueId === "string" && row.uniqueId.length > 0)
    return row.uniqueId;
  const uniqueId = randomUUID();
  store.set(DEVICE_KEY, JSON.stringify({ uniqueId }));
  return uniqueId;
};
