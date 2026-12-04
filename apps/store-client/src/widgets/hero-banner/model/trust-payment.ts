import type { CheckoutPaymentMethod } from "@/features/checkout";
import { dict } from "@/shared/config";

/** Which icon the UI draws for the item — the model stays free of components. */
export type TrustPaymentIcon = "card" | "wallet";

export interface TrustPaymentItem {
  title: string;
  subtitle: string;
  icon: TrustPaymentIcon;
}

/**
 * The fourth «Чому ми» item (TASK-2699): the strongest payment promise the
 * deployment can actually keep. Instalments are named only when they are
 * switched on, then card online, and otherwise payment on delivery — which is
 * always available, so an unset or garbled allowlist lands there too.
 */
export function pickTrustPaymentItem(
  methods: readonly CheckoutPaymentMethod[],
): TrustPaymentItem {
  const copy = dict.home.trustPayment;
  if (methods.includes("INSTALLMENTS")) {
    return { ...copy.installments, icon: "card" };
  }
  if (methods.includes("ONLINE")) {
    return { ...copy.online, icon: "card" };
  }
  return { ...copy.onDelivery, icon: "wallet" };
}
