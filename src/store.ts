/**
 * Sync key-value storage the GoPay Merchant client keeps its account, cached session,
 * device id and login cooldown in. A SQLite row, a JSON file or a Map all fit.
 */
export type GopayMerchantStore = {
  get(key: string): string | null | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
};

/** A Map-backed store: one process, or a test. */
export function createMemoryStore(): GopayMerchantStore {
  const rows = new Map<string, string>();
  return {
    get: (key) => rows.get(key) ?? null,
    set: (key, value) => {
      rows.set(key, value);
    },
    delete: (key) => {
      rows.delete(key);
    },
  };
}
