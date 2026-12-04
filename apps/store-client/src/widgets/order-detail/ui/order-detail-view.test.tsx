import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import {
  makeOrder,
  makeOrderItem,
  makeReturn,
} from "@/shared/test/msw-handlers";
import type { OrderEntity } from "@/entities/order";
import { dict } from "@/shared/config";
import { formatMoney, formatTime } from "@/shared/lib";
import { OrderDetailView } from "./order-detail-view";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  useSearchParams: () => ({ get: () => null }),
  usePathname: () => "/account/orders/order-1",
}));

const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

const d = dict.order.detail;
const pay = dict.order.payment;

function serve(overrides: Partial<OrderEntity> = {}) {
  server.use(
    http.get("*/api/orders/:id", () => HttpResponse.json(makeOrder(overrides))),
  );
}

async function renderDetail(overrides: Partial<OrderEntity> = {}) {
  serve(overrides);
  const view = renderWithProviders(
    <OrderDetailView orderId="order-1" />,
    authed,
  );
  await screen.findByRole("heading", {
    level: 1,
    name: dict.account.dashboard.orderHeading("ORDER-1"),
  });
  return view;
}

/** Filled (`default`) buttons — the screen may hold at most one. */
const primaries = (container: HTMLElement) =>
  container.querySelectorAll('[data-slot="button"][data-variant="default"]');

const panel = () => screen.queryByTestId("order-payment-panel");
const totals = () => within(screen.getByTestId("order-totals"));

describe("OrderDetailView (TASK-217)", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("links back to the order history and names the order in the h1", async () => {
    await renderDetail({ status: "SHIPPED" });
    expect(
      screen.getByRole("link", { name: dict.account.dashboard.nav.orders }),
    ).toHaveAttribute("href", "/account/orders");
    expect(
      screen.getByText(d.placedOn("1 червня 2026"), { exact: false }),
    ).toBeInTheDocument();
  });

  it("links every product name to its PDP and counts units, not lines", async () => {
    await renderDetail({
      items: [
        makeOrderItem({
          id: "i1",
          productName: "Кабель",
          productSlug: "cable",
          quantity: 2,
        }),
        makeOrderItem({
          id: "i2",
          productName: "Чохол",
          productSlug: "case",
          quantity: 1,
        }),
      ],
    });
    expect(screen.getByRole("link", { name: "Кабель" })).toHaveAttribute(
      "href",
      "/products/cable",
    );
    expect(screen.getByRole("link", { name: "Чохол" })).toHaveAttribute(
      "href",
      "/products/case",
    );
    expect(screen.getByTestId("order-detail-items")).toHaveTextContent(
      dict.orderHistory.itemCount(3),
    );
  });

  describe("timeline", () => {
    it("draws the four stages for an open order", async () => {
      await renderDetail({ status: "SHIPPED" });
      const list = screen.getByRole("list", { name: d.stepsAria });
      const items = within(list).getAllByRole("listitem");
      expect(items).toHaveLength(4);
      expect(
        items.filter((item) => item.getAttribute("data-state") === "done"),
      ).toHaveLength(2);
      expect(items[2]).toHaveAttribute("aria-current", "step");
      expect(screen.queryByTestId("order-closed-strip")).toBeNull();
    });

    it("replaces the timeline with a strip on a cancelled order", async () => {
      await renderDetail({
        status: "CANCELLED",
        paymentStatus: "REFUNDED",
        paymentMethod: "ONLINE",
      });
      expect(screen.queryByRole("list", { name: d.stepsAria })).toBeNull();
      expect(screen.getByTestId("order-closed-strip")).toHaveTextContent(
        d.closedCancelled,
      );
      expect(panel()).toHaveTextContent(pay.refundedTitle);
    });

    it("drops the strip when the panel already says «Замовлення скасовано»", async () => {
      await renderDetail({
        status: "CANCELLED",
        paymentStatus: "PENDING",
        paymentMethod: "ONLINE",
      });
      expect(panel()).toHaveTextContent(pay.orderCancelledTitle);
      expect(screen.queryByTestId("order-closed-strip")).toBeNull();
    });

    it("keeps the strip for a cancelled cash-on-delivery order (no panel)", async () => {
      await renderDetail({ status: "CANCELLED", paymentMethod: "ON_DELIVERY" });
      expect(panel()).toBeNull();
      expect(screen.getByTestId("order-closed-strip")).toBeInTheDocument();
    });

    // TASK-2544: the panel says «Частково оплачено», not «скасовано» — the
    // strip stays the one place that says the order is closed.
    it("keeps the strip for a cancelled part-paid cash-on-delivery order", async () => {
      await renderDetail({
        status: "CANCELLED",
        paymentStatus: "PARTIALLY_PAID",
        paymentMethod: "ON_DELIVERY",
        paidKop: 10_000,
        total: "179.00",
      });
      expect(panel()).toHaveTextContent(pay.partiallyPaidTitle);
      // Nothing is owed on a cancelled order — no «Залишок … при отриманні».
      expect(panel()?.textContent).not.toContain("Залишок");
      expect(screen.getByTestId("order-closed-strip")).toHaveTextContent(
        d.closedCancelled,
      );
    });
  });

  describe("payment panel", () => {
    it("paid — «Оплату отримано», no button", async () => {
      const { container } = await renderDetail({
        status: "SHIPPED",
        paymentStatus: "PAID",
        paymentMethod: "ONLINE",
      });
      expect(panel()).toHaveTextContent(pay.paidTitle);
      expect(panel()).toHaveTextContent(pay.paidBody);
      expect(primaries(container)).toHaveLength(0);
    });

    it("awaiting — the countdown, the hold-until time and one «Оплатити»", async () => {
      // 22 min 59 s left reads «23 хв» (rounded up).
      const expires = new Date(Date.now() + 23 * 60_000 - 1_000).toISOString();
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "ONLINE",
        reservationExpiresAt: expires,
        total: "3200.00",
      });
      expect(panel()).toHaveAttribute("data-tone", "warning");
      expect(panel()).toHaveTextContent(dict.orderHistory.awaitingPayment(23));
      expect(panel()).toHaveTextContent(pay.awaitingBody(formatTime(expires)));
      const buttons = primaries(container);
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveTextContent(/^Оплатити 3\s200\s₴$/);
    });

    it("confirming — this browser just paid: spinner copy, no button", async () => {
      sessionStorage.setItem(
        "checkout:payment-attempt:order-1",
        JSON.stringify({ paymentId: "p-1", startedAt: Date.now() }),
      );
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "ONLINE",
        reservationExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
      expect(panel()).toHaveTextContent(pay.pendingTitle);
      expect(panel()).toHaveTextContent(pay.pendingNote);
      expect(primaries(container)).toHaveLength(0);
    });

    it("stale — the callback never came: an OUTLINE retry", async () => {
      sessionStorage.setItem(
        "checkout:payment-attempt:order-1",
        JSON.stringify({ paymentId: "p-1", startedAt: Date.now() - 300_000 }),
      );
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "ONLINE",
      });
      expect(
        await within(
          await screen.findByTestId("order-payment-panel"),
        ).findByText(pay.slowTitle),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: pay.retry })).toHaveAttribute(
        "data-variant",
        "outline",
      );
      expect(primaries(container)).toHaveLength(0);
    });

    it("failed — destructive tint and one primary «Оплатити»", async () => {
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "FAILED",
        paymentMethod: "ONLINE",
      });
      expect(panel()).toHaveAttribute("data-tone", "negative");
      expect(panel()).toHaveTextContent(pay.failedTitle);
      const buttons = primaries(container);
      expect(buttons).toHaveLength(1);
      expect(buttons[0].textContent).toBe(
        dict.orderHistory.pay(formatMoney("998.00")),
      );
    });

    // TASK-2082: an instalment order holds its goods on the same deadline.
    it("instalments — the countdown and «Оплатити», like a card order", async () => {
      const expires = new Date(Date.now() + 23 * 60_000 - 1_000).toISOString();
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "INSTALLMENTS",
        reservationExpiresAt: expires,
        total: "3200.00",
      });
      expect(panel()).toHaveTextContent(dict.orderHistory.awaitingPayment(23));
      expect(panel()).toHaveTextContent(pay.awaitingBody(formatTime(expires)));
      const buttons = primaries(container);
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveTextContent(/^Оплатити 3\s200\s₴$/);
      expect(
        await screen.findByRole("button", { name: pay.payOnDelivery }),
      ).toHaveAttribute("data-variant", "outline");
    });

    it("switching to cash on delivery drops the panel and keeps focus on the page", async () => {
      let switched = false;
      server.use(
        http.get("*/api/orders/:id", () =>
          HttpResponse.json(
            makeOrder(
              switched
                ? { paymentMethod: "ON_DELIVERY", paymentStatus: "FAILED" }
                : {
                    paymentMethod: "ONLINE",
                    paymentStatus: "FAILED",
                    reservationExpiresAt: new Date(
                      Date.now() + 10 * 60_000,
                    ).toISOString(),
                  },
            ),
          ),
        ),
        http.post("*/api/orders/:orderId/pay-on-delivery", () => {
          switched = true;
          return HttpResponse.json(makeOrder({ paymentMethod: "ON_DELIVERY" }));
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<OrderDetailView orderId="order-1" />, authed);

      await user.click(
        await screen.findByRole("button", { name: pay.payOnDelivery }),
      );

      await waitFor(() => expect(panel()).toBeNull());
      // «Спосіб оплати» reads cash on delivery now.
      expect(
        totals().getByText(dict.checkout.payment.onDeliveryTitle),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          level: 1,
          name: dict.account.dashboard.orderHeading("ORDER-1"),
        }),
      ).toHaveFocus();
    });

    it("done — a delivered order whose payment failed: no retry", async () => {
      const { container } = await renderDetail({
        status: "DELIVERED",
        paymentStatus: "FAILED",
        paymentMethod: "ONLINE",
      });
      expect(panel()).toHaveTextContent(pay.orderClosedTitle);
      expect(primaries(container)).toHaveLength(0);
    });

    it("cash on delivery — no panel at all", async () => {
      const { container } = await renderDetail({
        status: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "ON_DELIVERY",
      });
      expect(panel()).toBeNull();
      expect(primaries(container)).toHaveLength(0);
    });

    // TASK-2544: part of the money recorded in the admin — the shopper sees
    // how much came in and what is left, not just the pill.
    it("cash on delivery, part-paid — «Сплачено X з Y» and the balance, no button", async () => {
      await renderDetail({
        status: "CONFIRMED",
        paymentStatus: "PARTIALLY_PAID",
        paymentMethod: "ON_DELIVERY",
        paidKop: 10_000,
        balanceKop: 7_900,
        total: "179.00",
      });
      expect(
        screen.getByText(
          pay.partiallyPaidBody(
            formatMoney("100.00"),
            formatMoney("179.00"),
            formatMoney("79.00"),
          ),
          // formatMoney's no-break space must survive on both sides.
          { normalizer: (text) => text },
        ),
      ).toBeInTheDocument();
      expect(panel()?.textContent).toContain(`Залишок ${formatMoney("79.00")}`);
      expect(within(panel()!).queryAllByRole("button")).toHaveLength(0);
    });
  });

  it("never reports a purchase — that event is the confirmation page's", async () => {
    const track = jest.fn();
    window.umami = { track };
    await renderDetail({
      status: "SHIPPED",
      paymentStatus: "PAID",
      paymentMethod: "ONLINE",
    });
    await screen.findByText(pay.paidTitle);
    expect(track).not.toHaveBeenCalledWith("purchase", expect.anything());
    delete window.umami;
  });

  describe("summary", () => {
    it("shows «Послуги» only when the order bought services", async () => {
      await renderDetail({ addonsTotal: "0.00" });
      expect(totals().queryByText(dict.order.addons)).toBeNull();
    });

    it("adds «Послуги», the coded discount in the sale colour and a priced delivery", async () => {
      await renderDetail({
        subtotal: "3295.00",
        addonsTotal: "150.00",
        discount: "330.00",
        discountCode: "WELCOME10",
        shippingCost: "85.00",
        total: "3200.00",
      });
      const rows = totals();
      expect(rows.getByText(dict.order.addons)).toBeInTheDocument();
      const discount = rows.getByText(/^–330\s₴$/);
      expect(discount).toHaveClass("text-sale");
      expect(
        rows.getByText(dict.order.discountWithCode("WELCOME10")),
      ).toBeInTheDocument();
      expect(rows.getByText(/^85\s₴$/)).toBeInTheDocument();
      expect(rows.getByText(/^3\s200\s₴$/)).toBeInTheDocument();
    });

    it("reads a free pickup as «Безкоштовно»", async () => {
      await renderDetail({ deliveryMethod: "PICKUP", shippingCost: "0.00" });
      expect(totals().getByText(dict.order.shippingFree)).toBeInTheDocument();
    });

    // TASK-2054 (owner decision B-13): a Nova Poshta order books 0 — the
    // recipient pays the carrier at the branch. Never «Безкоштовно», never
    // «Уточнить оператор»: the estimate, and what the branch collects.
    it("reads a Nova Poshta order at 0 as paid at the branch, with its estimate", async () => {
      await renderDetail({
        deliveryMethod: "NOVA_POSHTA",
        paymentMethod: "ON_DELIVERY",
        shippingCost: "0.00",
        total: "998.00",
        shippingAddress: {
          firstName: "Олена",
          lastName: "Коваль",
          address1: "Відділення №12",
          city: "Київ",
          npShippingEstimate: "95.00",
        } as OrderEntity["shippingAddress"],
      });
      expect(
        totals().getByText(/^≈ 95\s₴, оплата у відділенні$/),
      ).toBeInTheDocument();
      expect(
        totals().getByText(
          /^У відділенні сплатите замовлення 998\s₴ і доставку за тарифом Нової Пошти \(≈ 95\s₴\)$/,
        ),
      ).toBeInTheDocument();
      expect(totals().queryByText(dict.order.shippingFree)).toBeNull();
      expect(totals().queryByText(dict.order.shippingPending)).toBeNull();
      expect(
        totals().queryByText(dict.order.deliveryBlock.totalWithoutShipping),
      ).toBeNull();
    });

    it.each([
      ["ONLINE", dict.checkout.payment.onlineTitle],
      ["ON_DELIVERY", dict.checkout.payment.onDeliveryTitle],
    ] as const)("names the %s payment method", async (method, label) => {
      await renderDetail({ paymentMethod: method, status: "SHIPPED" });
      expect(
        totals().getByText(dict.order.paymentMethodLabel),
      ).toBeInTheDocument();
      expect(totals().getByText(label)).toBeInTheDocument();
    });
  });

  describe("delivery", () => {
    it("shows the ТТН with copy and track once the parcel is handed over", async () => {
      await renderDetail({
        status: "SHIPPED",
        trackingNumber: "20450123456789",
      });
      const block = within(screen.getByTestId("order-detail-delivery"));
      expect(block.getByText("20450123456789")).toBeInTheDocument();
      expect(
        block.getByRole("link", { name: dict.order.tracking.trackAria }),
      ).toBeInTheDocument();
      expect(block.queryByText(d.trackingNone)).toBeNull();
    });

    it("says «Ще не передано перевізнику» without one", async () => {
      await renderDetail({ trackingNumber: null });
      expect(
        within(screen.getByTestId("order-detail-delivery")).getByText(
          d.trackingNone,
        ),
      ).toBeInTheDocument();
    });

    it("lists method, recipient, city and branch from the snapshot", async () => {
      await renderDetail();
      const block = within(screen.getByTestId("order-detail-delivery"));
      expect(
        block.getByText(d.deliveryMethods.NOVA_POSHTA),
      ).toBeInTheDocument();
      expect(block.getByText("Олег Коваль")).toBeInTheDocument();
      expect(block.getByText("+380 50 123 4567")).toBeInTheDocument();
      expect(block.getByText("Київ")).toBeInTheDocument();
      expect(block.getByText("Відділення №1")).toBeInTheDocument();
    });

    // TASK-647: the same facts the confirmation page shows.
    it("shows the pickup point with its hours, phone and map link", async () => {
      await renderDetail({
        deliveryMethod: "PICKUP",
        shippingAddress: {
          firstName: "Олег",
          lastName: "Коваль",
          phone: "+380501234567",
          city: "Київ",
          address1: "вул. Хрещатик, 22",
          pickupPointName: "Магазин на Хрещатику",
          pickupPointAddress: "вул. Хрещатик, 22",
          pickupPointHours: "Пн–Сб 10:00–20:00",
          pickupPointPhone: "+380441234567",
          pickupPointMapUrl: "https://maps.app.goo.gl/abc",
        },
      });
      const block = within(screen.getByTestId("order-detail-delivery"));
      expect(
        block.getByText("Магазин на Хрещатику, вул. Хрещатик, 22"),
      ).toBeInTheDocument();
      expect(
        block.getByText("Пн–Сб 10:00–20:00 · +380441234567"),
      ).toBeInTheDocument();
      expect(
        block.getByRole("link", {
          name: new RegExp(dict.order.deliveryBlock.mapLink),
        }),
      ).toHaveAttribute("href", "https://maps.app.goo.gl/abc");
      // No carrier, no waybill row.
      expect(block.queryByText(d.trackingNone)).toBeNull();
    });

    it("tells an unpriced «інша доставка» that an operator will quote it", async () => {
      await renderDetail({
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
      const block = within(screen.getByTestId("order-detail-delivery"));
      expect(block.getByText("Укрпошта, індекс 88000")).toBeInTheDocument();
      expect(
        block.getByText(dict.order.deliveryBlock.otherNote),
      ).toBeInTheDocument();
    });

    it("shows the customer's notes in their own card", async () => {
      await renderDetail({ notes: "Зателефонуйте перед відправкою." });
      expect(screen.getByTestId("order-detail-notes")).toHaveTextContent(
        "Зателефонуйте перед відправкою.",
      );
    });
  });

  // TASK-1962: the order's return requests, with what was decided and why.
  describe("return history", () => {
    it("lists every return request of the order", async () => {
      server.use(
        http.get("*/api/orders/:orderId/returns", () =>
          HttpResponse.json({
            data: [
              makeReturn({ id: "aaaa1111-x", status: "REQUESTED" }),
              makeReturn({
                id: "bbbb2222-y",
                status: "APPROVED",
                decision: "REPAIR",
                decisionReason: "Гарантійний випадок",
                decidedAt: "2026-06-12T09:00:00.000Z",
              }),
            ],
          }),
        ),
      );
      await renderDetail({ status: "DELIVERED" });

      const history = await screen.findByRole("region", {
        name: dict.returnRequest.historyTitle,
      });
      expect(within(history).getAllByRole("article")).toHaveLength(2);
      expect(history).toHaveTextContent("Гарантійний випадок");
    });

    it("shows no history section for an order without returns", async () => {
      await renderDetail({ status: "DELIVERED" });

      expect(
        screen.queryByRole("region", { name: dict.returnRequest.historyTitle }),
      ).not.toBeInTheDocument();
    });
  });

  describe("actions", () => {
    it("offers cancel on a PENDING order", async () => {
      await renderDetail({ status: "PENDING" });
      expect(
        screen.getByRole("button", { name: dict.cancelOrder.trigger }),
      ).toBeInTheDocument();
    });

    it("offers a return on a DELIVERED order only", async () => {
      await renderDetail({ status: "DELIVERED" });
      expect(
        screen.getByRole("button", {
          name: dict.returnRequest.triggerAria("#ORDER-1"),
        }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: dict.cancelOrder.trigger }),
      ).toBeNull();
    });
  });

  it("not found — the card with one way back to the list", async () => {
    server.use(
      http.get("*/api/orders/:id", () =>
        HttpResponse.json({ message: "Not found" }, { status: 404 }),
      ),
    );
    const { container } = renderWithProviders(
      <OrderDetailView orderId="nope" />,
      authed,
    );

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { level: 1 })).toHaveTextContent(
      dict.order.notFoundHeading,
    );
    expect(alert).toHaveTextContent(dict.order.notFoundBody);
    expect(
      within(alert).getByRole("link", { name: d.backToList }),
    ).toHaveAttribute("href", "/account/orders");
    expect(primaries(container)).toHaveLength(1);
  });

  it("load error — says so and retries the request", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/orders/:id", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json(makeOrder({ status: "SHIPPED" }));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<OrderDetailView orderId="order-1" />, authed);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(dict.order.loadErrorBody);
    await user.click(
      within(alert).getByRole("button", { name: dict.common.tryAgain }),
    );

    expect(
      await screen.findByRole("list", { name: d.stepsAria }),
    ).toBeInTheDocument();
  });

  it("shows the skeleton while the order loads", () => {
    serve();
    renderWithProviders(<OrderDetailView orderId="order-1" />, authed);
    expect(screen.getByTestId("order-detail-skeleton")).toBeInTheDocument();
    // The way back is a real link even before the order lands (the mockup
    // keeps it outside the skeleton).
    expect(
      screen.getByRole("link", { name: dict.account.dashboard.nav.orders }),
    ).toHaveAttribute("href", "/account/orders");
  });
});
