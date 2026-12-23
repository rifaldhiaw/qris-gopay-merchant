import type { SettledPayment } from "../matching";
import { ANALYTICS_URL, BASE_URL } from "./endpoints";
import { authHeaders } from "./headers";
import { send } from "./http";
import type { CachedAuth } from "./storage";

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null ? (value as Json) : null;

const unwrapHit = (item: unknown): unknown => asRecord(item)?._source ?? item;

/** Analytics answers as a list or wrapped in `transactions`/`hits`/`data`; null when unreadable. */
export const analyticsList = (body: unknown): unknown[] | null => {
  const row = asRecord(body);
  if (!row) return null;
  if (Array.isArray(row.transactions)) return row.transactions;
  if (Array.isArray(row.hits)) return row.hits.map(unwrapHit);
  const hits = asRecord(row.hits);
  if (hits && Array.isArray(hits.hits)) return hits.hits.map(unwrapHit);
  if (Array.isArray(row.data)) return row.data.map(unwrapHit);
  return null;
};

/** Journal rows wrap the transaction in `metadata.transaction`; rows without one are skipped. */
export const journalList = (body: unknown): unknown[] => {
  const row = asRecord(body);
  if (!row) return [];
  const items = Array.isArray(row.data)
    ? row.data
    : Array.isArray(row.hits)
      ? row.hits
      : [];
  const result: unknown[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const metadata = record ? asRecord(record.metadata) : null;
    const transaction = metadata ? asRecord(metadata.transaction) : null;
    if (!transaction) continue;
    const tx: Json = { ...transaction };
    if (
      tx.transaction_id == null &&
      tx.id == null &&
      tx.order_id == null &&
      typeof record?.id === "string"
    )
      tx.transaction_id = record.id;
    result.push(tx);
  }
  return result;
};

/** GoPay Merchant reports amounts in sen: gross_amount 100100 is Rp1.001. */
export const toTransaction = (raw: unknown): SettledPayment | null => {
  const tx = asRecord(unwrapHit(raw));
  if (!tx) return null;
  const id = tx.transaction_id ?? tx.id ?? tx.order_id;
  if (typeof id !== "string" || id.length === 0) return null;
  const status = String(tx.status ?? tx.transaction_status ?? "").toLowerCase();
  if (status && status !== "settlement" && status !== "capture") return null;
  const type = String(tx.payment_type ?? "").toLowerCase();
  if (type && type !== "qris" && type !== "gopay") return null;
  const rawAmount = Number(tx.real_gross_amount ?? tx.gross_amount ?? tx.amount);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) return null;
  const at = new Date(String(tx.transaction_time ?? tx.time ?? ""));
  if (Number.isNaN(at.getTime())) return null;
  return { transactionId: id, amount: Math.round(rawAmount / 100), at };
};

/** Analytics history over the window; the newer source, tried before the journal. */
export const analyticsRequest = (
  fetchImpl: typeof fetch,
  auth: CachedAuth,
  uniqueId: string,
  from: Date,
  to: Date,
): Promise<Response> => {
  const url = new URL(ANALYTICS_URL);
  url.searchParams.append("from", "0");
  url.searchParams.append("size", "100");
  url.searchParams.append("statuses", "SETTLEMENT,CAPTURE,REFUND,PARTIAL_REFUND");
  url.searchParams.append(
    "payment_types",
    "QRIS,GOPAY,OFFLINE_CREDIT_CARD,OFFLINE_DEBIT_CARD,CREDIT_CARD",
  );
  url.searchParams.append("start_time", from.toISOString());
  url.searchParams.append("end_time", to.toISOString());
  url.searchParams.append("merchant_ids", auth.merchantId);
  return send(fetchImpl, url.toString(), {
    method: "GET",
    headers: authHeaders(uniqueId, auth.token),
  });
};

/** Journal history over the window; the older source, kept as the fallback. */
export const journalRequest = (
  fetchImpl: typeof fetch,
  auth: CachedAuth,
  uniqueId: string,
  from: Date,
  to: Date,
): Promise<Response> => {
  const startTime = from.toISOString();
  const endTime = to.toISOString();
  return send(fetchImpl, `${BASE_URL}/journals/search`, {
    method: "POST",
    headers: {
      ...authHeaders(uniqueId, auth.token),
      accept: "application/json, text/plain, */*, application/vnd.journal.v1+json",
    },
    body: JSON.stringify({
      from: 0,
      size: 100,
      sort: { time: { order: "desc" } },
      included_categories: { incoming: ["transaction_share", "action"] },
      query: [
        {
          clauses: [
            {
              op: "not",
              clauses: [
                {
                  clauses: [
                    {
                      field: "metadata.source",
                      op: "in",
                      value: ["GOSAVE_ONLINE", "GoSave", "GODEALS_ONLINE"],
                    },
                    {
                      field: "metadata.gopay.source",
                      op: "in",
                      value: ["GOSAVE_ONLINE", "GoSave", "GODEALS_ONLINE"],
                    },
                  ],
                  op: "or",
                },
              ],
            },
            {
              field: "metadata.transaction.status",
              op: "in",
              value: ["settlement", "capture", "refund", "partial_refund"],
            },
            {
              op: "or",
              clauses: [
                {
                  op: "or",
                  clauses: [
                    {
                      field: "metadata.transaction.payment_type",
                      op: "in",
                      value: [
                        "qris",
                        "gopay",
                        "offline_credit_card",
                        "offline_debit_card",
                        "credit_card",
                      ],
                    },
                  ],
                },
              ],
            },
            {
              field: "metadata.transaction.transaction_time",
              op: "gte",
              value: startTime,
            },
            {
              field: "metadata.transaction.transaction_time",
              op: "lte",
              value: endTime,
            },
            {
              field: "metadata.transaction.merchant_id",
              op: "equal",
              value: auth.merchantId,
            },
          ],
          op: "and",
        },
      ],
    }),
  });
};
