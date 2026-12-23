import { fail } from "../errors";
import { TIMEOUT_MS } from "./endpoints";

/** One upstream call with the shared timeout and a readable failure. */
export const send = async (
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> => {
  try {
    return await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    fail(502, "payment_failed", "GoPay Merchant tidak dapat dihubungi. Coba lagi.");
  }
};

export const readJson = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};
