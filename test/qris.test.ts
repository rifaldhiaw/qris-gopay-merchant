import { describe, expect, test } from "bun:test";

import { QrisGobizError } from "../src/errors";
import { dynamicQris, QrisCode } from "../src/qris";

const STATIC_QRIS =
  "00020101021126180016ID.CO.QRIS.WWW5204581253033605802ID5909KASIR POP6007JAKARTA61051011062070503***630438F3";
const DYNAMIC_100123 =
  "00020101021226180016ID.CO.QRIS.WWW52045812530336054061001235802ID5909KASIR POP6007JAKARTA61051011062070503***6304F8B8";
const MIDTRANS_QRIS =
  "00020101021226620014COM.GO-JEK.WWW011993600914349052630340210G4905263030303UKE51440014ID.CO.QRIS.WWW0215AID0607336128660303UKE5204341453033605802ID5904Test6007BANDUNG6105402845409789000.0062475036c032f87c-f773-4619-aefa-675e1f06f9210703A016304A623";

describe("QRIS codes", () => {
  test("injects the amount and recomputes the CRC", () => {
    const parsed = QrisCode.parse(STATIC_QRIS);
    expect(parsed).not.toBeNull();
    expect(parsed?.withAmount(100123)).toBe(DYNAMIC_100123);
    expect(QrisCode.parse(DYNAMIC_100123)).not.toBeNull();
    expect(QrisCode.parse(MIDTRANS_QRIS)).not.toBeNull();
  });

  test("a dynamic code takes a new amount", () => {
    const once = QrisCode.parse(STATIC_QRIS)?.withAmount(12345) ?? "";
    const again = QrisCode.parse(once)?.withAmount(500);
    expect(again).toContain("5403500");
  });

  test("rejects a broken CRC and text that is not a QRIS", () => {
    expect(QrisCode.parse(`${STATIC_QRIS.slice(0, -1)}0`)).toBeNull();
    expect(QrisCode.parse("hello world")).toBeNull();
  });

  test("dynamicQris fails with payment_unavailable when the static code is missing", () => {
    expect(() => dynamicQris(undefined, 100123)).toThrow(QrisGobizError);
    try {
      dynamicQris("x", 100123);
    } catch (error) {
      expect(error).toMatchObject({ status: 503, code: "payment_unavailable" });
    }
  });
});
