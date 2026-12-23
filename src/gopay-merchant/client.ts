import { fail, QrisGopayMerchantError } from "../errors";
import type { SettledPayment } from "../matching";
import { QrisCode, qrisWithAmount } from "../qris";
import type { GopayMerchantStore } from "../store";
import {
  analyticsList,
  analyticsRequest,
  journalList,
  journalRequest,
  toTransaction,
} from "./history";
import { readJson } from "./http";
import { loginWithCredentials } from "./login";
import {
  type CachedAuth,
  clearAuth,
  clearRetry,
  deviceUniqueId,
  readAccount,
  readAuth,
  readRetry,
  writeAccount,
  writeAuth,
  writeRetry,
} from "./storage";
import type {
  GopayMerchantConfig,
  GopayMerchantGateway,
  GopayMerchantSettingView,
} from "./types";

export type GopayMerchantClientOptions = {
  store: GopayMerchantStore;
  /** Replaces the global fetch; a fake drives history in tests. */
  fetch?: typeof fetch;
  /** Replaces curl on PATH. */
  curl?: string;
};

/** The GoPay Merchant QRIS account, login and history reader for one merchant. */
export type GopayMerchantClient = GopayMerchantGateway & {
  setting(): GopayMerchantSettingView;
  saveConfig(
    input: { email: string; password?: string; qris: string },
    updatedBy?: string | null,
  ): GopayMerchantSettingView;
  saveAuth(input: { token: string; merchantId: string }): GopayMerchantSettingView;
  testLogin(input: {
    email: string;
    password?: string;
  }): Promise<{ merchantId: string; merchantName: string | null }>;
  /** The stored static QRIS with this amount injected; fails 503 when it is missing. */
  dynamicQris(amount: number): string;
};

/**
 * GoPay Merchant client for QRIS payments: logs in with the merchant's email and
 * password, caches the token in the store, and reads the merchant's
 * transaction history for a watcher. Only the host's server talks to GoPay Merchant.
 */
export function createGopayMerchantClient(
  options: GopayMerchantClientOptions,
): GopayMerchantClient {
  const { store } = options;
  const fetchImpl = options.fetch ?? fetch;
  const curl = options.curl ?? "curl";

  const config = (): GopayMerchantConfig => {
    const account = readAccount(store);
    return { email: account.email, password: account.password, qris: account.qris };
  };

  const setting = (): GopayMerchantSettingView => {
    const account = readAccount(store);
    const retry = readRetry(store);
    const active = retry && retry.until > Date.now() ? retry : null;
    const auth = readAuth(store);
    return {
      configured: Boolean(account.email && account.password && account.qris),
      email: account.email ?? null,
      hasPassword: Boolean(account.password),
      qris: account.qris ?? null,
      updatedAt: account.updatedAt,
      updatedBy: account.updatedBy,
      retryAt: active ? new Date(active.until).toISOString() : null,
      retryMessage: active ? active.message : null,
      hasAuth: auth !== null,
      merchantId: auth?.merchantId ?? null,
    };
  };

  /**
   * Saves a token and merchant id copied from the browser session, so polling
   * can skip the email/password login while GoPay Merchant rate-limits it.
   */
  const saveAuth = (input: {
    token: string;
    merchantId: string;
  }): GopayMerchantSettingView => {
    if (input.token.split(".").length < 3)
      fail(
        400,
        "validation_failed",
        "Token tidak valid: salin access_token lengkap (beberapa bagian dipisah titik), bukan hanya header-nya.",
      );
    writeAuth(store, { token: input.token, merchantId: input.merchantId });
    clearRetry(store);
    return setting();
  };

  /**
   * Saves the account and static QRIS; a blank password keeps the stored one.
   * Only a credential change drops the cached token and the login pause, so
   * replacing just the QRIS never spends a GoPay Merchant login.
   */
  const saveConfig = (
    input: { email: string; password?: string; qris: string },
    updatedBy: string | null = null,
  ): GopayMerchantSettingView => {
    const existing = config();
    const password = input.password?.trim() ? input.password.trim() : existing.password;
    if (!password) fail(400, "validation_failed", "Password GoPay Merchant wajib diisi.");
    if (!QrisCode.parse(input.qris)) fail(400, "validation_failed", "QRIS tidak valid.");
    const credentialsChanged =
      Boolean(existing.email && existing.password) &&
      (existing.email !== input.email || existing.password !== password);
    writeAccount(store, { email: input.email, password, qris: input.qris }, updatedBy);
    if (credentialsChanged) {
      clearAuth(store);
      clearRetry(store);
    }
    return setting();
  };

  let inFlight: Promise<CachedAuth> | null = null;

  const loginWith = (email: string, password: string) =>
    loginWithCredentials({
      email,
      password,
      uniqueId: deviceUniqueId(store),
      fetch: fetchImpl,
      curl,
    });

  const login = async (): Promise<CachedAuth> => {
    const { email, password } = config();
    if (!email || !password)
      fail(
        503,
        "payment_unavailable",
        "Akun GoPay Merchant belum dikonfigurasi di server ini.",
      );
    const result = await loginWith(email, password);
    const auth = { token: result.token, merchantId: result.merchantId };
    writeAuth(store, auth);
    return auth;
  };

  const authenticate = (force = false): Promise<CachedAuth> => {
    if (!force) {
      const cached = readAuth(store);
      if (cached) return Promise.resolve(cached);
      const retry = readRetry(store);
      if (retry && retry.until > Date.now())
        return Promise.reject(
          new QrisGopayMerchantError(502, "payment_failed", retry.message),
        );
    }
    if (inFlight) return inFlight;
    const tracked = login()
      .then((auth) => {
        clearRetry(store);
        return auth;
      })
      .catch((error: unknown) => {
        const message =
          error instanceof QrisGopayMerchantError
            ? error.message
            : "Login GoPay Merchant gagal. Coba lagi.";
        writeRetry(store, message);
        throw error;
      })
      .finally(() => {
        if (inFlight === tracked) inFlight = null;
      });
    inFlight = tracked;
    return tracked;
  };

  /**
   * Checks credentials without saving them; a successful check with the stored
   * credentials warms the token cache so the next payment check skips the login.
   */
  const testLogin: GopayMerchantClient["testLogin"] = async (input) => {
    const existing = config();
    const retry = readRetry(store);
    if (retry && retry.until > Date.now()) fail(502, "payment_failed", retry.message);
    const password = input.password?.trim() ? input.password.trim() : existing.password;
    if (!password) fail(400, "validation_failed", "Password GoPay Merchant wajib diisi.");
    try {
      const result = await loginWith(input.email, password);
      if (existing.email === input.email && existing.password === password) {
        writeAuth(store, { token: result.token, merchantId: result.merchantId });
        clearRetry(store);
      }
      return {
        merchantId: result.merchantId,
        merchantName: result.merchantName,
      };
    } catch (error) {
      const message =
        error instanceof QrisGopayMerchantError
          ? error.message
          : "Login GoPay Merchant gagal. Coba lagi.";
      writeRetry(store, message);
      throw error;
    }
  };

  const readHistory = async (from: Date, to: Date): Promise<unknown[]> => {
    const uniqueId = deviceUniqueId(store);
    let auth = await authenticate();
    let refreshed = false;
    const reauthenticate = async (): Promise<CachedAuth> => {
      try {
        refreshed = true;
        return await authenticate(true);
      } catch (error) {
        const reason =
          error instanceof QrisGopayMerchantError ? error.message : "coba lagi";
        fail(
          502,
          "payment_failed",
          `Token GoPay Merchant ditolak (401) dan login ulang gagal: ${reason}`,
        );
      }
    };
    let analytics = await analyticsRequest(fetchImpl, auth, uniqueId, from, to);
    if (analytics.status === 401) {
      auth = await reauthenticate();
      analytics = await analyticsRequest(fetchImpl, auth, uniqueId, from, to);
    }
    if (analytics.ok) {
      const parsed = analyticsList(await readJson(analytics));
      if (parsed && parsed.length > 0) return parsed;
    }
    let journal = await journalRequest(fetchImpl, auth, uniqueId, from, to);
    if (journal.status === 401) {
      if (!refreshed) auth = await reauthenticate();
      journal = await journalRequest(fetchImpl, auth, uniqueId, from, to);
    }
    if (!journal.ok)
      fail(502, "payment_failed", "Riwayat transaksi GoPay Merchant tidak dapat dibaca.");
    return journalList(await readJson(journal));
  };

  const history = async ({
    from,
    to,
  }: {
    from: Date;
    to: Date;
  }): Promise<SettledPayment[]> => {
    const list = await readHistory(from, to);
    return list.map(toTransaction).filter((row): row is SettledPayment => row !== null);
  };

  const dynamicQris = (amount: number): string => {
    const stored = config().qris;
    const qris = stored ? qrisWithAmount(stored, amount) : null;
    if (!qris)
      fail(
        503,
        "payment_unavailable",
        "QRIS GoPay Merchant belum dikonfigurasi di server ini.",
      );
    return qris;
  };

  return {
    setting,
    saveConfig,
    saveAuth,
    testLogin,
    history,
    dynamicQris,
  };
}
