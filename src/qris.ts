import { fail } from "./errors";

type Field = readonly [tag: string, value: string];

/**
 * An EMVCo QRIS string the merchant saved, with a payment amount injected on
 * demand: the stored value is a static code and [withAmount] turns it into the
 * dynamic form a GoPay or QRIS app reads.
 */
export class QrisCode {
  private constructor(private readonly fields: readonly Field[]) {}

  /** Parses a static QRIS; null when the checksum or a required tag is wrong. */
  static parse(raw: string): QrisCode | null {
    const text = raw.trim();
    if (text.length < 12 || !text.startsWith("0002")) return null;
    const fields = readFields(text);
    if (!fields) return null;
    const crcs = fields.filter((field) => field[0] === "63");
    if (crcs.length !== 1) return null;
    const body = text.substring(0, text.length - 4);
    if (crc16(body) !== crcs[0][1].toUpperCase()) return null;
    const dynamic = fields.filter((field) => field[0] === "01");
    if (dynamic.length !== 1) return null;
    return new QrisCode(fields.filter((field) => field[0] !== "63"));
  }

  /** The code for one payment: amount in tag 54, dynamic tag 01, fresh CRC. */
  withAmount(amount: number): string {
    const fields: [string, string][] = [];
    for (const [tag, value] of this.fields) {
      if (tag === "01") fields.push(["01", "12"]);
      else if (tag !== "54") fields.push([tag, value]);
    }
    const amountField: [string, string] = ["54", String(amount)];
    const index = fields.findIndex((field) => field[0] === "58");
    if (index < 0) fields.push(amountField);
    else fields.splice(index, 0, amountField);
    const body = `${encode(fields)}6304`;
    return `${body}${crc16(body)}`;
  }
}

/** Builds the dynamic QRIS or fails with the payment-unavailable code. */
export const dynamicQris = (staticQris: string | undefined, amount: number): string => {
  const parsed = staticQris ? QrisCode.parse(staticQris) : null;
  if (!parsed)
    fail(503, "payment_unavailable", "QRIS GoBiz belum dikonfigurasi di server ini.");
  return parsed.withAmount(amount);
};

const readFields = (text: string): Field[] | null => {
  const fields: Field[] = [];
  let at = 0;
  while (at < text.length) {
    if (at + 4 > text.length) return null;
    const tag = text.substring(at, at + 2);
    const length = Number.parseInt(text.substring(at + 2, at + 4), 10);
    if (!Number.isInteger(length)) return null;
    const end = at + 4 + length;
    if (end > text.length) return null;
    fields.push([tag, text.substring(at + 4, end)]);
    at = end;
  }
  return fields;
};

const encode = (fields: readonly Field[]): string =>
  fields
    .map(([tag, value]) => `${tag}${String(value.length).padStart(2, "0")}${value}`)
    .join("");

/** CRC-16/CCITT-FALSE, the checksum EMVCo specifies for QRIS. */
const crc16 = (text: string): string => {
  let crc = 0xffff;
  for (let index = 0; index < text.length; index++) {
    crc ^= text.charCodeAt(index) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
};
