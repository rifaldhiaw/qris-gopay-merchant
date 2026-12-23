/** Error codes a host maps to its own HTTP error shape. */
export type QrisGobizErrorCode =
  "payment_unavailable" | "payment_failed" | "validation_failed";

export class QrisGobizError extends Error {
  constructor(
    readonly status: number,
    readonly code: QrisGobizErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "QrisGobizError";
  }
}

type Fail = (status: number, code: QrisGobizErrorCode, message: string) => never;

/** Throws a QrisGobizError; typed `never` so callers narrow after `if (!x) fail(...)`. */
export const fail: Fail = (status, code, message) => {
  throw new QrisGobizError(status, code, message);
};
