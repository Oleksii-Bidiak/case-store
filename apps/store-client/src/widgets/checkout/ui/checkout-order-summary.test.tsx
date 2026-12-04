import { http, HttpResponse } from "msw";
import { renderWithProviders, screen, waitFor } from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeCart } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { formatMoney } from "@/shared/lib";
import { CheckoutOrderSummary } from "./checkout-order-summary";
import { clearAppliedDiscount } from "@/features/apply-discount";

/**
 * The delivery estimate is a proxied Nova Poshta call, and the shipping row is
 * the only place its outcome shows. TASK-402: a failed or zero estimate used to
 * fall through to `deliveryEstimateValue` — "3–5 робочих днів" printed in a row
 * whose label reads "Доставка" and whose neighbours are all money.
 */
const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

/** The one NP city ref that enables the estimate query. */
const CITY_REF = "city-ref-1";

describe("CheckoutOrderSummary", () => {
  beforeEach(() => {
    clearAppliedDiscount();
    window.sessionStorage.clear();
  });

  // TASK-2054 (owner decision B-13): the recipient pays Nova Poshta at the
  // branch at NP's tariff. The estimate is a reference beside the row — it is
  // never added to «До сплати», and the summary says what the branch collects.
  describe("Nova Poshta — paid at the branch (TASK-2054)", () => {
    const flat = (el: Element | null | undefined) =>
      el?.textContent?.replace(/\s/g, " ") ?? "";
    const totalRow = () =>
      screen.getByText(dict.checkout.totalLine).parentElement as HTMLElement;

    it("shows «≈ 60 ₴, оплата у відділенні» and keeps it out of the total", async () => {
      renderWithProviders(
        <CheckoutOrderSummary npCityRef={CITY_REF} />,
        authed,
      );

      expect(
        await screen.findByText(/≈ 60\s₴, оплата у відділенні/),
      ).toBeInTheDocument();
      // 998 ₴ of goods (default cart) — not 1058.
      expect(flat(totalRow()).replace(/\s/g, "")).toContain("998₴");
      expect(flat(totalRow()).replace(/\s/g, "")).not.toContain("1058");
      expect(screen.queryByText(dict.checkout.shippingCostUnknown)).toBeNull();
      expect(
        screen.queryByText(dict.checkout.delivery.summaryWithoutShipping),
      ).toBeNull();
    });

    it("cash on delivery: says the branch collects the order AND the delivery", async () => {
      renderWithProviders(
        <CheckoutOrderSummary
          npCityRef={CITY_REF}
          paymentMethod="ON_DELIVERY"
        />,
        authed,
      );

      expect(
        await screen.findByText(
          /^У відділенні сплатите замовлення 998\s₴ і доставку за тарифом Нової Пошти \(≈ 60\s₴\)$/,
        ),
      ).toBeInTheDocument();
    });

    it("paid by card: only the delivery is left for the branch", async () => {
      renderWithProviders(
        <CheckoutOrderSummary npCityRef={CITY_REF} paymentMethod="ONLINE" />,
        authed,
      );

      expect(
        await screen.findByText(
          /^Доставку \(≈ 60\s₴\) сплатите у відділенні Нової Пошти$/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/У відділенні сплатите замовлення/)).toBeNull();
    });

    it("an estimate that fails reads «За тарифом Нової Пошти» — not «уточнить оператор»", async () => {
      server.use(
        http.get("*/api/delivery/estimate", () =>
          HttpResponse.json(
            { statusCode: 503, message: "Nova Poshta is unavailable" },
            { status: 503 },
          ),
        ),
      );

      renderWithProviders(
        <CheckoutOrderSummary
          npCityRef={CITY_REF}
          paymentMethod="ON_DELIVERY"
        />,
        authed,
      );

      expect(
        await screen.findByText("За тарифом Нової Пошти, оплата у відділенні"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /^У відділенні сплатите замовлення 998\s₴ і доставку за тарифом Нової Пошти$/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(dict.checkout.shippingCostUnknown)).toBeNull();
      // An ETA is not a price — it must not stand in for one.
      expect(
        screen.queryByText(dict.checkout.deliveryEstimateValue),
      ).toBeNull();
    });

    it("says the same for an estimate that comes back without a cost", async () => {
      server.use(
        http.get("*/api/delivery/estimate", () =>
          HttpResponse.json({ data: { cost: "0.00", etaDays: 2 } }),
        ),
      );

      renderWithProviders(
        <CheckoutOrderSummary npCityRef={CITY_REF} />,
        authed,
      );

      expect(
        await screen.findByText("За тарифом Нової Пошти, оплата у відділенні"),
      ).toBeInTheDocument();
    });
  });
  it("asks the shopper to select a city before anything is estimated", async () => {
    renderWithProviders(<CheckoutOrderSummary />, authed);

    const hint = await screen.findByText(dict.checkout.shippingSelectCity);
    // TASK-647: a neutral hint, not a figure — muted, never mono, no note.
    expect(hint).toHaveClass("text-muted-foreground");
    expect(hint).not.toHaveClass("font-mono");
    expect(
      screen.queryByText(dict.checkout.delivery.summaryWithoutShipping),
    ).toBeNull();
  });

  // TASK-1097: a city typed by hand is not an NP city still to be chosen.
  it("never asks a manually typed city to be selected", async () => {
    renderWithProviders(
      <CheckoutOrderSummary method="NOVA_POSHTA" npManual />,
      authed,
    );

    expect(
      await screen.findByText(dict.checkout.shippingCostUnknown),
    ).not.toHaveClass("font-mono");
    expect(screen.queryByText(dict.checkout.shippingSelectCity)).toBeNull();
  });

  // ── TASK-646: the shipping row follows the delivery method ─────────────────
  const shippingRow = (method: string) =>
    screen.getByText(dict.checkout.delivery.summaryLine(method))
      .parentElement as HTMLElement;

  it("names the method and makes pickup free — no ETA, no sum", async () => {
    renderWithProviders(<CheckoutOrderSummary method="PICKUP" />, authed);

    expect(
      await screen.findByText(dict.checkout.delivery.free),
    ).toBeInTheDocument();
    expect(shippingRow(dict.checkout.delivery.short.PICKUP)).toHaveTextContent(
      dict.checkout.delivery.free,
    );
    expect(screen.queryByText(dict.checkout.deliveryEstimateLabel)).toBeNull();
    expect(
      screen.queryByText(dict.checkout.delivery.summaryWithoutShipping),
    ).toBeNull();
  });

  it("adds the courier's price below the free threshold", async () => {
    renderWithProviders(<CheckoutOrderSummary method="COURIER" />, authed);

    // 998 ₴ of goods (default cart) + 150 ₴ courier.
    await waitFor(() =>
      expect(
        shippingRow(dict.checkout.delivery.short.COURIER).textContent?.replace(
          /\s/g,
          "",
        ),
      ).toContain("150₴"),
    );
    expect(
      screen
        .getByText(dict.checkout.totalLine)
        .parentElement?.textContent?.replace(/\s/g, ""),
    ).toContain("1148₴");
  });

  it.each([
    ["OTHER", false],
    ["NOVA_POSHTA", true],
  ] as const)(
    "says «уточнить оператор» and that the total excludes it — %s, manual=%s",
    async (method, npManual) => {
      renderWithProviders(
        <CheckoutOrderSummary
          method={method}
          npManual={npManual}
          npCityRef={CITY_REF}
        />,
        authed,
      );

      expect(
        await screen.findByText(dict.checkout.delivery.summaryWithoutShipping),
      ).toBeInTheDocument();
      expect(screen.getByText(dict.checkout.shippingCostUnknown)).toHaveClass(
        "italic",
      );
      // The manual path never shows an NP estimate, even with a ref around.
      expect(
        screen.queryByText(dict.checkout.deliveryEstimateLabel),
      ).toBeNull();
    },
  );

  it("keeps the promo control for a guest, with no sign-in detour (TASK-2010)", async () => {
    renderWithProviders(<CheckoutOrderSummary npCityRef={CITY_REF} />);

    // The field itself stays — a shopper holding a code must see somewhere to
    // put it. Since TASK-2010 a guest may apply it here and now; checkout
    // creates the account it needs.
    expect(
      await screen.findByLabelText(dict.discounts.inputAria),
    ).toBeInTheDocument();
    expect(screen.queryByText(dict.discounts.guestHint)).toBeNull();
    expect(
      screen.queryByRole("link", { name: dict.discounts.signInCta }),
    ).toBeNull();
  });

  it("reports a failed cart load instead of rendering an empty summary", async () => {
    server.use(
      http.get("*/api/cart", () =>
        HttpResponse.json({ statusCode: 500 }, { status: 500 }),
      ),
    );

    renderWithProviders(<CheckoutOrderSummary />, authed);

    expect(
      await screen.findByText(dict.checkout.summaryError),
    ).toBeInTheDocument();
  });

  // TASK-2519: the checkout total ignored the add-on services the cart page
  // and the server both charge for.
  describe("add-on services (TASK-2519)", () => {
    const totalRow = () =>
      screen.getByText(dict.checkout.totalLine).parentElement as HTMLElement;
    const stripped = (amount: string) => formatMoney(amount).replace(/\s/g, "");

    it("shows the add-on services line and adds it to «До сплати»", async () => {
      const cart = makeCart(); // subtotal 998.00
      cart.data.totals.addonsTotal = "500.00";
      server.use(http.get("*/api/cart", () => HttpResponse.json(cart)));

      renderWithProviders(<CheckoutOrderSummary method="PICKUP" />, authed);

      const line = await screen.findByText(dict.cart.addonServicesLine);
      expect(line.parentElement?.textContent?.replace(/\s/g, "")).toContain(
        stripped("500.00"),
      );
      expect(totalRow().textContent?.replace(/\s/g, "")).toContain(
        stripped("1498.00"),
      );
    });

    it("omits the line when no add-on service is selected", async () => {
      renderWithProviders(<CheckoutOrderSummary method="PICKUP" />, authed);

      await screen.findByText(dict.checkout.totalLine);
      expect(screen.queryByText(dict.cart.addonServicesLine)).toBeNull();
      expect(totalRow().textContent?.replace(/\s/g, "")).toContain(
        stripped("998.00"),
      );
    });
  });
});
