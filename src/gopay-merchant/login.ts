import { execFileSync } from "node:child_process";

import { fail } from "../errors";
import { BASE_URL, CLIENT_ID, TIMEOUT_MS } from "./endpoints";
import { authHeaders } from "./headers";
import { readJson, send } from "./http";
import type { CachedAuth } from "./storage";

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null ? (value as Json) : null;

const headerArgs = (headers: Record<string, string>): string[] =>
  Object.entries(headers).flatMap(([key, value]) => ["-H", `${key}: ${value}`]);

/**
 * A curl POST for the login call: GoPay Merchant can refuse Bun's TLS fingerprint, so a
 * browser-shaped curl request on IPv4 is used instead. The body goes over stdin
 * so credentials never appear in the process list.
 */
const curlPost = (
  curl: string,
  url: string,
  headers: Record<string, string>,
  body: string,
): Json | null => {
  let output: string;
  try {
    output = execFileSync(
      curl,
      ["-4", "-s", "-X", "POST", url, ...headerArgs(headers), "--data-binary", "@-"],
      {
        encoding: "utf8",
        timeout: TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        input: body,
      },
    );
  } catch {
    return null;
  }
  if (!output) return null;
  try {
    return asRecord(JSON.parse(output));
  } catch {
    return null;
  }
};

const loginError = (body: Json | null): string | null => {
  const errors = body?.errors;
  if (Array.isArray(errors) && errors.length > 0)
    return String(asRecord(errors[0])?.message ?? "akun ditolak");
  const message = body?.message ?? body?.error_description;
  return typeof message === "string" ? message : null;
};

const firstMerchant = (body: unknown): { id: string; name: string | null } | null => {
  const row = asRecord(body);
  if (!row) return null;
  const raw = Array.isArray(body)
    ? body
    : Array.isArray(row.merchants)
      ? row.merchants
      : Array.isArray(row.hits)
        ? row.hits
        : Array.isArray(row.data)
          ? row.data
          : [];
  for (const item of raw) {
    const merchant = asRecord(asRecord(item)?._source ?? item);
    if (!merchant) continue;
    const id = merchant.id ?? merchant.merchant_id;
    if (typeof id === "string" && id.length > 0)
      return {
        id,
        name: typeof merchant.merchant_name === "string" ? merchant.merchant_name : null,
      };
  }
  return null;
};

export type LoginResult = CachedAuth & { merchantName: string | null };

export type LoginInput = {
  email: string;
  password: string;
  uniqueId: string;
  fetch?: typeof fetch;
  curl?: string;
};

/** Logs in with email and password through one curl path, then resolves the merchant id. */
export async function loginWithCredentials(input: LoginInput): Promise<LoginResult> {
  const fetchImpl = input.fetch ?? fetch;
  const curl = input.curl ?? "curl";
  const warmupBody = JSON.stringify({
    email: input.email,
    login_type: "password",
    client_id: CLIENT_ID,
  });
  const tokenPayload = JSON.stringify({
    client_id: CLIENT_ID,
    grant_type: "password",
    data: { email: input.email, password: input.password },
  });
  // One stable unique id for the whole flow, like the portal's device id; curl
  // avoids Bun's TLS fingerprint on the login endpoint.
  curlPost(
    curl,
    `${BASE_URL}/goid/login/request`,
    authHeaders(input.uniqueId),
    warmupBody,
  );
  const tokenBody = curlPost(
    curl,
    `${BASE_URL}/goid/token`,
    authHeaders(input.uniqueId),
    tokenPayload,
  );
  if (!tokenBody) fail(502, "payment_failed", "Login GoPay Merchant gagal. Coba lagi.");
  const failure = loginError(tokenBody);
  if (failure) fail(502, "payment_failed", `Login GoPay Merchant gagal: ${failure}`);
  const token =
    typeof tokenBody.access_token === "string" ? tokenBody.access_token : null;
  if (token === null || token.length === 0)
    fail(
      502,
      "payment_failed",
      `Login GoPay Merchant gagal: ${String(tokenBody.message ?? tokenBody.error_description ?? "akun ditolak")}`,
    );

  const merchantResponse = await send(fetchImpl, `${BASE_URL}/v1/merchants/search`, {
    method: "POST",
    headers: authHeaders(input.uniqueId, token),
    body: JSON.stringify({ from: 0, to: 50, _source: ["id", "merchant_name"] }),
  });
  const merchant = firstMerchant(await readJson(merchantResponse));
  if (!merchantResponse.ok || !merchant)
    fail(502, "payment_failed", "Merchant GoPay Merchant tidak ditemukan.");

  return { token, merchantId: merchant.id, merchantName: merchant.name };
}
