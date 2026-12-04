import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  waitFor,
  userEvent,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeOrder, makeReturn } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { formatMoney } from "@/shared/lib";
import { statusBadgeStyle } from "@/entities/order";
import { OrderConfirmationView } from "./order-confirmation-view";

// next/navigation is unavailable under jsdom — mock the router.
const mockReplace = jest.fn();
const mockPush = jest.fn();
// The query string the page is opened with — `?payment=handoff-failed` when
// checkout could not reach the bank (TASK-2082), nothing otherwise.
let mockSearch = "";
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  useSearchParams: () => new URLSearchParams(mockSearch),
  usePathname: () => "/orders/order-1/confirmation",
}));

afterEach(() => {
  mockSearch = "";
});

/** An unpaid card order whose deadline is 23 minutes away (TASK-2082). */
const unpaidOnline = (overrides: Parameters<typeof makeOrder>[0] = {}) =>
  makeOrder({
    paymentMethod: "ONLINE",
    reservationExpiresAt: new Date(Date.now() + 23 * 60_000).toISOString(),
    ...overrides,
  });

const payLabel = dict.orderHistory.pay(formatMoney("998.00"));

const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

/**
 * TASK-119-D (absorbs TASK-111): the confirmation page must render the UA order
 * shape produced by checkout — `deliveryAddress` → `address1`, `country: "UA"` —
 * without crashing, and localize the country rather than show a raw ISO code.
 */
describe("OrderConfirmationView", () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockPush.mockClear();
  });

  it("renders the UA shipping address fields for a fetched order", async () => {
    server.use(
      http.get("*/api/orders/:id", () => HttpResponse.json(makeOrder())),
    );

    renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

    expect(
      await screen.findByRole("heading", { name: dict.order.thankYou }),
    ).toBeInTheDocument();
    expect(screen.getByText("Олег Коваль")).toBeInTheDocument();
    expect(screen.getByText("Відділення №1")).toBeInTheDocument();
    expect(screen.getByText("Київ")).toBeInTheDocument();
    // The stored digits, shown in the UA mask.
    expect(screen.getByText("+380 50 123 4567")).toBeInTheDocument();
    // Status badges render Ukrainian labels, not raw enums (TASK-129).
    expect(screen.getByText("Очікує підтвердження")).toBeInTheDocument();
    expect(screen.getByText("Оплата: Очікує оплати")).toBeInTheDocument();
    expect(screen.queryByText("PENDING")).not.toBeInTheDocument();
  });

  it("paints PARTIALLY_REFUNDED like the other pages, not in the grey PENDING fallback (TASK-802)", async () => {
    server.use(
      http.get("*/api/orders/:id", () =>
        HttpResponse.json(makeOrder({ paymentStatus: "PARTIALLY_REFUNDED" })),
      ),
    );

    renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

    const label = await screen.findByText(
      dict.order.paymentLabel("PARTIALLY_REFUNDED"),
    );
    const badge = label.closest('[data-slot="badge"]');
    expect(badge).toHaveAttribute(
      "data-variant",
      statusBadgeStyle("PARTIALLY_REFUNDED").variant,
    );
    // §2 (TASK-868): a refund is muted, the same as REFUNDED — not red, and
    // not the primary tint the in-progress PENDING wears.
    expect(badge).toHaveAttribute("data-variant", "tint-muted");
    expect(badge).toHaveAttribute(
      "data-variant",
      statusBadgeStyle("REFUNDED").variant,
    );
  });

  it("names both status badges through the sr-only <dt>, not an aria-label (TASK-868)", async () => {
    server.use(
      http.get("*/api/orders/:id", () =>
        HttpResponse.json(
          makeOrder({ status: "SHIPPED", paymentStatus: "PAID" }),
        ),
      ),
    );

    renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

    const order = (
      await screen.findByText(dict.order.orderStatusLabels.SHIPPED)
    ).closest('[data-slot="badge"]');
    const payment = screen
      .getByText(dict.order.paymentLabel("PAID"))
      .closest('[data-slot="badge"]');

    expect(order).toHaveAttribute("data-variant", "tint-primary");
    expect(order).toHaveClass("bg-primary/30");
    expect(payment).toHaveAttribute("data-variant", "tint-success");
    for (const badge of [order, payment]) {
      expect(badge).not.toHaveAttribute("aria-label");
      expect(badge?.closest("dd")?.previousElementSibling?.tagName).toBe("DT");
    }
  });

  // ── TASK-609: the return door on the page the email links to ──────────────
  describe("return request", () => {
    const trigger = dict.returnRequest.triggerAria("#ORDER-1");

    it("offers a return on a delivered order", async () => {
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder({ status: "DELIVERED" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      expect(
        await screen.findByRole("button", { name: trigger }),
      ).toBeInTheDocument();
    });

    it.each(["PENDING", "SHIPPED", "CANCELLED"] as const)(
      "offers nothing on a %s order",
      async (status) => {
        server.use(
          http.get("*/api/orders/:id", () =>
            HttpResponse.json(makeOrder({ status })),
          ),
        );

        renderWithProviders(
          <OrderConfirmationView orderId="order-1" />,
          authed,
        );
        await screen.findByRole("heading", { name: dict.order.thankYou });

        expect(
          screen.queryByRole("button", { name: trigger }),
        ).not.toBeInTheDocument();
      },
    );
  });

  // ── TASK-1962: the order's return requests, not only the door to a new one ─
  describe("return history", () => {
    it("lists the order's return requests with their decision", async () => {
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder({ status: "DELIVERED" })),
        ),
        http.get("*/api/orders/:orderId/returns", () =>
          HttpResponse.json({
            data: [
              makeReturn({
                status: "REJECTED",
                decision: "REJECT",
                decisionReason: "Сліди використання",
                decidedAt: "2026-06-12T09:00:00.000Z",
              }),
            ],
          }),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      const history = await screen.findByRole("region", {
        name: dict.returnRequest.historyTitle,
      });
      expect(history).toHaveTextContent("Сліди використання");
      expect(history).toHaveTextContent(
        dict.returnRequest.decisionLabels.REJECT,
      );
    });

    it("shows no history section for an order without returns", async () => {
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder({ status: "DELIVERED" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });

      expect(
        screen.queryByRole("region", { name: dict.returnRequest.historyTitle }),
      ).not.toBeInTheDocument();
    });
  });

  it("localizes the country code instead of rendering the raw ISO value", async () => {
    server.use(
      http.get("*/api/orders/:id", () =>
        HttpResponse.json(
          makeOrder({
            billingAddress: {
              firstName: "ТОВ",
              lastName: "Ромашка",
              address1: "вул. Банкова, 1",
              city: "Київ",
              country: "UA",
            },
          }),
        ),
      ),
    );

    renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

    expect(await screen.findByText("Україна")).toBeInTheDocument();
    expect(screen.queryByText("UA")).not.toBeInTheDocument();
  });

  // ── TASK-647 / TASK-1022: «Доставка» instead of «Адреса доставки» ─────────
  describe("delivery block", () => {
    const t = dict.order.deliveryBlock;

    async function renderWith(
      overrides: Parameters<typeof makeOrder>[0],
    ): Promise<void> {
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder(overrides)),
        ),
      );
      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });
    }

    const totals = () => within(screen.getByTestId("order-totals"));

    it("pickup — the point, its hours and map, and a free delivery", async () => {
      await renderWith({
        deliveryMethod: "PICKUP",
        shippingCost: "0.00",
        shippingAddress: {
          firstName: "Олег",
          lastName: "Коваль",
          phone: "380501234567",
          city: "Київ",
          address1: "вул. Хрещатик, 22",
          pickupPointName: "Магазин на Хрещатику",
          pickupPointAddress: "вул. Хрещатик, 22",
          pickupPointHours: "Пн–Сб 10:00–20:00",
          pickupPointMapUrl: "https://maps.app.goo.gl/abc",
        },
      });

      const block = within(screen.getByTestId("order-delivery"));
      expect(
        block.getByText(t.pickupTitle("Магазин на Хрещатику")),
      ).toBeInTheDocument();
      // Who collects it and how to reach them (OrderConfirmation.dc.html).
      expect(block.getByText("Олег Коваль")).toBeInTheDocument();
      expect(block.getByText("+380 50 123 4567")).toBeInTheDocument();
      expect(block.getByText("Київ, вул. Хрещатик, 22")).toBeInTheDocument();
      expect(block.getByText("Пн–Сб 10:00–20:00")).toBeInTheDocument();
      expect(
        block.getByRole("link", { name: new RegExp(t.mapLink) }),
      ).toBeInTheDocument();
      expect(block.getByText(t.pickupNote)).toBeInTheDocument();
      expect(totals().getByText(dict.order.shippingFree)).toBeInTheDocument();
    });

    it("other — the operator note, «Уточнить оператор» and the note under «Разом»", async () => {
      await renderWith({
        deliveryMethod: "OTHER",
        shippingCost: "0.00",
        shippingAddress: {
          firstName: "Олег",
          lastName: "Коваль",
          city: "Ужгород",
          address1: "Укрпошта, індекс 88000",
          shippingCostPending: true,
        },
      });

      const block = within(screen.getByTestId("order-delivery"));
      expect(block.getByText(t.methods.OTHER)).toBeInTheDocument();
      expect(block.getByText(t.otherNote)).toBeInTheDocument();
      expect(
        totals().getByText(dict.order.shippingPending),
      ).toBeInTheDocument();
      expect(totals().getByText(t.totalWithoutShipping)).toBeInTheDocument();
    });

    it("drops the billing block when there is none, or it repeats the delivery", async () => {
      await renderWith({ billingAddress: null });
      expect(screen.queryByTestId("order-billing-address")).toBeNull();
      expect(
        screen.queryByRole("heading", { name: dict.order.billingAddress }),
      ).toBeNull();
    });

    it("drops a billing copy identical to the delivery address", async () => {
      // makeOrder's default delivery address, repeated as billing.
      await renderWith({
        billingAddress: {
          firstName: "Олег",
          lastName: "Коваль",
          phone: "+380501234567",
          city: "Київ",
          address1: "Відділення №1",
          country: "UA",
        },
      });
      expect(screen.queryByTestId("order-billing-address")).toBeNull();
    });
  });

  it("redirects unauthenticated visitors to login with a return path", async () => {
    renderWithProviders(<OrderConfirmationView orderId="order-1" />, {
      auth: { isAuthenticated: false, isInitializing: false },
    });

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        "/login?redirect=/orders/order-1/confirmation",
      ),
    );
  });

  // ── TASK-261: purchase analytics ───────────────────────────────────────────
  describe("purchase analytics", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    afterEach(() => {
      delete window.umami;
    });

    it("does not report purchase again when the shopper comes back to pay (TASK-217)", async () => {
      // «Оплатити» in the account hands off to the provider, whose result_url
      // is this page again. The order was bought once; the funnel counts once.
      const track = jest.fn();
      window.umami = { track };
      server.use(
        http.get("*/api/orders/:id", () => HttpResponse.json(makeOrder())),
      );

      const first = renderWithProviders(
        <OrderConfirmationView orderId="order-1" />,
        authed,
      );
      await screen.findByRole("heading", { name: dict.order.thankYou });
      await waitFor(() =>
        expect(track).toHaveBeenCalledWith("purchase", expect.anything()),
      );
      first.unmount();

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });

      expect(
        track.mock.calls.filter(([name]) => name === "purchase"),
      ).toHaveLength(1);
    });

    it("reports purchase once with the order id and amount after the order loads", async () => {
      const track = jest.fn();
      window.umami = { track };
      server.use(
        http.get("*/api/orders/:id", () => HttpResponse.json(makeOrder())),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });

      await waitFor(() =>
        expect(track).toHaveBeenCalledWith("purchase", {
          orderId: "order-1",
          amount: "998.00",
        }),
      );
      expect(
        track.mock.calls.filter(([name]) => name === "purchase"),
      ).toHaveLength(1);
    });

    it("does not report purchase for an unauthenticated visitor (order never loads)", async () => {
      const track = jest.fn();
      window.umami = { track };

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, {
        auth: { isAuthenticated: false, isInitializing: false },
      });

      await waitFor(() => expect(mockReplace).toHaveBeenCalled());
      expect(track).not.toHaveBeenCalled();
    });
  });

  // ── TASK-330-B: what this page is allowed to say about money ───────────────
  //
  // The shopper arrives via the provider's `result_url`. That redirect is
  // unauthenticated and anyone can type it; the money is settled by a signed
  // server-to-server callback that may land seconds later, or by the reconcile
  // cron if it never lands at all (docs/payments-liqpay.md §3–§4). Every
  // assertion below exists to stop the page getting ahead of the server.
  describe("payment status", () => {
    beforeEach(() => {
      sessionStorage.clear();
    });

    /** Pretend this browser was just handed off to the provider for order-1. */
    function withRecentAttempt() {
      sessionStorage.setItem(
        "checkout:payment-attempt:order-1",
        JSON.stringify({ paymentId: "payment-1", startedAt: Date.now() }),
      );
    }

    it("does NOT claim the order is paid while the server still says PENDING", async () => {
      withRecentAttempt();
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(unpaidOnline({ paymentStatus: "PENDING" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });

      // Coming back from the provider proves nothing. Until the callback lands
      // the page says it is checking — and the badge still reads "очікує оплати".
      expect(
        await screen.findByRole("heading", {
          name: dict.order.payment.pendingTitle,
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.paidTitle),
      ).not.toBeInTheDocument();
      expect(screen.getByText("Оплата: Очікує оплати")).toBeInTheDocument();
      expect(screen.queryByText(/Оплата: Оплачено/)).not.toBeInTheDocument();
    });

    it("stays quiet about payment for a cash-on-delivery order", async () => {
      // No attempt in this browser: the order is PENDING and correctly so, and
      // telling that shopper we are "confirming their payment" would be its own
      // small lie.
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder({ paymentStatus: "PENDING" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);
      await screen.findByRole("heading", { name: dict.order.thankYou });

      expect(
        screen.queryByText(dict.order.payment.pendingTitle),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.paidTitle),
      ).not.toBeInTheDocument();
    });

    // TASK-2082 (B-13): one panel everywhere — the confirmation page no longer
    // keeps an unpaid card order's countdown to itself.
    it("counts down an unpaid card order and makes «Оплатити» the one primary", async () => {
      server.use(
        http.get("*/api/orders/:id", () => HttpResponse.json(unpaidOnline())),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      expect(
        await screen.findByRole("heading", {
          name: dict.orderHistory.awaitingPayment(23),
        }),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: payLabel })).toHaveAttribute(
        "data-variant",
        "default",
      );
      expect(
        screen.getByRole("link", { name: dict.common.continueShopping }),
      ).toHaveAttribute("data-variant", "outline");
    });

    it("names a failed handoff from checkout (?payment=handoff-failed)", async () => {
      mockSearch = "payment=handoff-failed";
      server.use(
        http.get("*/api/orders/:id", () => HttpResponse.json(unpaidOnline())),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      expect(
        await screen.findByRole("heading", {
          name: dict.order.payment.handoffFailedTitle,
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: payLabel }),
      ).toBeInTheDocument();
    });

    it("reports payment only once the server itself reports PAID", async () => {
      withRecentAttempt();
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(makeOrder({ paymentStatus: "PAID" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      expect(
        await screen.findByRole("heading", {
          name: dict.order.payment.paidTitle,
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.pendingTitle),
      ).not.toBeInTheDocument();
    });

    it("offers a retry on a failed payment, and it opens a NEW attempt", async () => {
      // The provider refuses a second payment under an id it has already seen,
      // so "try again" cannot mean resubmitting the old handoff — it has to ask
      // the server for a fresh Payment with a fresh id.
      const submit = jest
        .spyOn(HTMLFormElement.prototype, "submit")
        .mockImplementation(() => {});
      const paymentIds: string[] = [];

      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(unpaidOnline({ paymentStatus: "FAILED" })),
        ),
        http.post("*/api/payments/orders/:orderId/checkout", () => {
          const paymentId = `payment-${paymentIds.length + 2}`;
          paymentIds.push(paymentId);
          return HttpResponse.json(
            {
              data: {
                paymentId,
                url: "https://provider.example/checkout",
                method: "POST",
                fields: { data: "NEW", signature: "NEWSIG" },
              },
            },
            { status: 201 },
          );
        }),
      );

      const user = userEvent.setup();
      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      await user.click(await screen.findByRole("button", { name: payLabel }));

      await waitFor(() => expect(paymentIds).toEqual(["payment-2"]));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

      submit.mockRestore();
    });

    it("explains a retry that could not start, claiming nothing about the money", async () => {
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(unpaidOnline({ paymentStatus: "FAILED" })),
        ),
        http.post("*/api/payments/orders/:orderId/checkout", () =>
          HttpResponse.json({ message: "unavailable" }, { status: 503 }),
        ),
      );

      const user = userEvent.setup();
      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      await user.click(await screen.findByRole("button", { name: payLabel }));

      expect(
        await screen.findByText(dict.order.payment.retryUnavailable),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.paidTitle),
      ).not.toBeInTheDocument();
    });

    describe("one primary action (TASK-865)", () => {
      const continueLink = () =>
        screen.getByRole("link", { name: dict.common.continueShopping });

      it("leaves «Оплатити» as the only primary on a failed payment", async () => {
        server.use(
          http.get("*/api/orders/:id", () =>
            HttpResponse.json(unpaidOnline({ paymentStatus: "FAILED" })),
          ),
        );

        renderWithProviders(
          <OrderConfirmationView orderId="order-1" />,
          authed,
        );

        const retry = await screen.findByRole("button", { name: payLabel });
        expect(retry).toHaveAttribute("data-variant", "default");
        expect(continueLink()).toHaveAttribute("data-variant", "outline");
      });

      it("keeps «Продовжити покупки» primary when nothing else is", async () => {
        server.use(
          http.get("*/api/orders/:id", () =>
            HttpResponse.json(makeOrder({ paymentStatus: "PAID" })),
          ),
        );

        renderWithProviders(
          <OrderConfirmationView orderId="order-1" />,
          authed,
        );
        await screen.findByRole("heading", { name: dict.order.thankYou });

        expect(continueLink()).toHaveAttribute("data-variant", "default");
      });

      it("keeps it primary on a failed payment of a closed order — no retry there", async () => {
        server.use(
          http.get("*/api/orders/:id", () =>
            HttpResponse.json(
              makeOrder({ paymentStatus: "FAILED", status: "CANCELLED" }),
            ),
          ),
        );

        renderWithProviders(
          <OrderConfirmationView orderId="order-1" />,
          authed,
        );
        await screen.findByRole("heading", { name: dict.order.thankYou });

        expect(
          screen.queryByRole("button", { name: payLabel }),
        ).not.toBeInTheDocument();
        expect(continueLink()).toHaveAttribute("data-variant", "default");
      });
    });

    it("offers «Оплатити» again when the callback never arrived", async () => {
      // An attempt older than the wait window (the shopper came back from the
      // bank without paying): no more spinner, the unpaid panel is back.
      sessionStorage.setItem(
        "checkout:payment-attempt:order-1",
        JSON.stringify({
          paymentId: "payment-1",
          startedAt: Date.now() - 5 * 60 * 1000,
        }),
      );
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(unpaidOnline({ paymentStatus: "PENDING" })),
        ),
      );

      renderWithProviders(<OrderConfirmationView orderId="order-1" />, authed);

      expect(
        await screen.findByRole("button", { name: payLabel }),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.pendingTitle),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(dict.order.payment.paidTitle),
      ).not.toBeInTheDocument();
    });
  });
});
