/** Error codes a host maps to its own HTTP error shape. */
export type QrisGopayMerchantErrorCode =
  "payment_unavailable" | "payment_failed" | "validation_failed";

export class QrisGopayMerchantError extends Error {
  constructor(
    readonly status: number,
    readonly code: QrisGopayMerchantErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "QrisGopayMerchantError";
  }
}

type Fail = (status: number, code: QrisGopayMerchantErrorCode, message: string) => never;

/** Throws a QrisGopayMerchantError; typed `never` so callers narrow after `if (!x) fail(...)`. */
export const fail: Fail = (status, code, message) => {
  throw new QrisGopayMerchantError(status, code, message);
};
