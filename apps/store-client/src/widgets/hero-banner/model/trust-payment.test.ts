import { dict } from "@/shared/config";
import { pickTrustPaymentItem } from "./trust-payment";

const copy = dict.home.trustPayment;

describe("pickTrustPaymentItem (TASK-2699)", () => {
  it("promises instalments only when instalments are switched on", () => {
    expect(
      pickTrustPaymentItem(["ON_DELIVERY", "ONLINE", "INSTALLMENTS"]),
    ).toEqual({ ...copy.installments, icon: "card" });
    expect(pickTrustPaymentItem(["ON_DELIVERY", "INSTALLMENTS"])).toEqual({
      ...copy.installments,
      icon: "card",
    });
  });

  it("falls back to the online-payment item when cards are on but instalments are off", () => {
    expect(pickTrustPaymentItem(["ON_DELIVERY", "ONLINE"])).toEqual({
      ...copy.online,
      icon: "card",
    });
  });

  it("offers payment on delivery when nothing else is configured", () => {
    expect(pickTrustPaymentItem(["ON_DELIVERY"])).toEqual({
      ...copy.onDelivery,
      icon: "wallet",
    });
    // An unset or garbled allowlist parses down to cash on delivery only —
    // and even an empty list must never fall through to the instalment promise.
    expect(pickTrustPaymentItem([])).toEqual({
      ...copy.onDelivery,
      icon: "wallet",
    });
  });

  it("never promises «без переплат» in any variant", () => {
    for (const item of Object.values(copy)) {
      expect(`${item.title} ${item.subtitle}`).not.toMatch(/без переплат/i);
    }
  });
});
