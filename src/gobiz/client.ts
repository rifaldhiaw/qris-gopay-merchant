import { fail, QrisGobizError } from "../errors";
import { dynamicQris as buildDynamicQris, QrisCode } from "../qris";
import type { GobizStore } from "../store";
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
  GobizConfig,
  GobizGateway,
  GobizSettingView,
  GobizTransaction,
} from "./types";

export type GobizClientOptions = {
  store: GobizStore;
  /** Replaces the global fetch; a fake drives history in tests. */
  fetch?: typeof fetch;
  /** Replaces curl on PATH. */
  curl?: string;
};

/** The GoBiz QRIS account, login and history reader for one merchant. */
export type GobizClient = GobizGateway & {
  config(): GobizConfig;
  configured(): boolean;
  setting(): GobizSettingView;
  saveConfig(
    input: { email: string; password?: string; qris: string },
    updatedBy?: string | null,
  ): GobizSettingView;
  saveAuth(input: { token: string; merchantId: string }): GobizSettingView;
  testLogin(input: {
    email: string;
    password?: string;
  }): Promise<{ ok: true; merchantId: string; merchantName: string | null }>;
  /** The stored static QRIS with this amount injected; fails 503 when it is missing. */
  dynamicQris(amount: number): string;
};

/**
 * GoBiz client for QRIS payments: logs in with the merchant's email and
 * password, caches the token in the store, and reads the merchant's
 * transaction history for a watcher. Only the host's server talks to GoBiz.
 */
export function createGobizClient(options: GobizClientOptions): GobizClient {
  const { store } = options;
  const fetchImpl = options.fetch ?? fetch;
  const curl = options.curl ?? "curl";

  const config = (): GobizConfig => {
    const account = readAccount(store);
    return { email: account.email, password: account.password, qris: account.qris };
  };

  const configured = (): boolean => {
    const current = config();
    return Boolean(current.email && current.password && current.qris);
  };

  const setting = (): GobizSettingView => {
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
      authToken: auth?.token ?? null,
      merchantId: auth?.merchantId ?? null,
    };
  };

  /**
   * Saves a token and merchant id copied from the browser session, so polling
   * can skip the email/password login while GoBiz rate-limits it.
   */
  const saveAuth = (input: { token: string; merchantId: string }): GobizSettingView => {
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
   * replacing just the QRIS never spends a GoBiz login.
   */
  const saveConfig = (
    input: { email: string; password?: string; qris: string },
    updatedBy: string | null = null,
  ): GobizSettingView => {
    const existing = config();
    const password = input.password?.trim() ? input.password.trim() : existing.password;
    if (!password) fail(400, "validation_failed", "Password GoBiz wajib diisi.");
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
      fail(503, "payment_unavailable", "Akun GoBiz belum dikonfigurasi di server ini.");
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
        return Promise.reject(new QrisGobizError(502, "payment_failed", retry.message));
    }
    if (inFlight) return inFlight;
    const tracked = login()
      .then((auth) => {
        clearRetry(store);
        return auth;
      })
      .catch((error: unknown) => {
        const message =
          error instanceof QrisGobizError
            ? error.message
            : "Login GoBiz gagal. Coba lagi.";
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
  const testLogin: GobizClient["testLogin"] = async (input) => {
    const existing = config();
    const retry = readRetry(store);
    if (retry && retry.until > Date.now()) fail(502, "payment_failed", retry.message);
    const password = input.password?.trim() ? input.password.trim() : existing.password;
    if (!password) fail(400, "validation_failed", "Password GoBiz wajib diisi.");
    try {
      const result = await loginWith(input.email, password);
      if (existing.email === input.email && existing.password === password) {
        writeAuth(store, { token: result.token, merchantId: result.merchantId });
        clearRetry(store);
      }
      return {
        ok: true,
        merchantId: result.merchantId,
        merchantName: result.merchantName,
      };
    } catch (error) {
      const message =
        error instanceof QrisGobizError ? error.message : "Login GoBiz gagal. Coba lagi.";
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
        const reason = error instanceof QrisGobizError ? error.message : "coba lagi";
        fail(
          502,
          "payment_failed",
          `Token GoBiz ditolak (401) dan login ulang gagal: ${reason}`,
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
      fail(502, "payment_failed", "Riwayat transaksi GoBiz tidak dapat dibaca.");
    return journalList(await readJson(journal));
  };

  const history = async ({
    from,
    to,
  }: {
    from: Date;
    to: Date;
  }): Promise<GobizTransaction[]> => {
    const list = await readHistory(from, to);
    return list.map(toTransaction).filter((row): row is GobizTransaction => row !== null);
  };

  return {
    config,
    configured,
    setting,
    saveConfig,
    saveAuth,
    testLogin,
    history,
    dynamicQris: (amount: number) => buildDynamicQris(config().qris, amount),
  };
}
