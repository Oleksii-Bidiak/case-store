import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeDeliveryMethods, makeOrder } from "@/shared/test/msw-handlers";
import { useGetOrder, type OrderEntity } from "@/entities/order";
import { dict } from "@/shared/config";
import { formatMoney, formatTime } from "@/shared/lib";
import { Toaster } from "@/shared/ui";
import { OrderPaymentPanel } from "./order-payment-panel";

/**
 * OrderPaymentPanel — what the shopper is told about the money, and when they
 * are offered a way to pay again (TASK-330-B / TASK-407), and — since TASK-2082
 * — the one «unpaid order» panel of every order page: the reason, the deadline,
 * «Оплатити X ₴» and «Оплачу при отриманні» (TASK-2083).
 */
const copy = dict.order.payment;

const MINUTE = 60_000;
/** 22 min 59 s left reads «23 хв» (rounded up). */
const in23 = () => new Date(Date.now() + 23 * MINUTE - 1_000).toISOString();

/** An unpaid card order, its deadline 23 minutes away, Nova Poshta at the branch. */
function unpaidOrder(overrides: Partial<OrderEntity> = {}): OrderEntity {
  return makeOrder({
    paymentMethod: "ONLINE",
    paymentStatus: "PENDING",
    status: "PENDING",
    reservationExpiresAt: in23(),
    ...overrides,
  }).data;
}

type PanelProps = React.ComponentProps<typeof OrderPaymentPanel>;

function renderPanel(props: Partial<PanelProps> = {}) {
  return renderWithProviders(
    <>
      <OrderPaymentPanel
        order={unpaidOrder({ paymentStatus: "FAILED" })}
        now={Date.now()}
        hasRecentAttempt={false}
        isAwaitingCallback={false}
        {...props}
      />
      <Toaster />
    </>,
    { auth: { isAuthenticated: true, accessToken: "token" } },
  );
}

/** Filled (`default`) buttons — the panel holds at most one. */
const primaries = (container: HTMLElement) =>
  container.querySelectorAll('[data-slot="button"][data-variant="default"]');

const payButton = (total = "998.00") =>
  screen.queryByRole("button", {
    name: dict.orderHistory.pay(formatMoney(total)),
  });
const switchButton = () =>
  screen.queryByRole("button", { name: copy.payOnDelivery });
const retryButton = () => screen.queryByRole("button", { name: copy.retry });

/** Let the delivery-methods query land before asserting an absence. */
async function deliveryOptionsLoaded(flag: { served: boolean }) {
  await waitFor(() => expect(flag.served).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("OrderPaymentPanel — the unpaid order (TASK-2082)", () => {
  describe("the reason in the title", () => {
    it("the handoff to the bank broke — «Не вдалося перейти до оплати»", () => {
      renderPanel({ order: unpaidOrder(), handoffFailed: true });
      expect(
        screen.getByRole("heading", { name: copy.handoffFailedTitle }),
      ).toBeInTheDocument();
    });

    it("the card was refused — «Оплата не пройшла»", () => {
      renderPanel({ order: unpaidOrder({ paymentStatus: "FAILED" }) });
      expect(
        screen.getByRole("heading", { name: copy.failedTitle }),
      ).toBeInTheDocument();
    });

    it("otherwise — «Очікує оплати · N хв»", () => {
      renderPanel({ order: unpaidOrder() });
      expect(
        screen.getByRole("heading", {
          name: dict.orderHistory.awaitingPayment(23),
        }),
      ).toBeInTheDocument();
    });

    it("counts an instalment order the same way", () => {
      renderPanel({ order: unpaidOrder({ paymentMethod: "INSTALLMENTS" }) });
      expect(
        screen.getByRole("heading", {
          name: dict.orderHistory.awaitingPayment(23),
        }),
      ).toBeInTheDocument();
      expect(payButton()).toBeInTheDocument();
    });
  });

  it("says until when the goods are held", () => {
    const order = unpaidOrder({ paymentStatus: "FAILED" });
    renderPanel({ order });
    expect(
      screen.getByText(
        copy.awaitingBody(formatTime(order.reservationExpiresAt!)),
      ),
    ).toBeInTheDocument();
  });

  it("pays the order total only — the Nova Poshta estimate stays out — with the branch note under it", () => {
    // TASK-2054: the NP tariff is paid at the branch, never inside the total,
    // the LiqPay amount or cash on delivery.
    const order = unpaidOrder({
      total: "998.00",
      shippingCost: "0.00",
      shippingAddress: {
        firstName: "Олег",
        lastName: "Коваль",
        phone: "+380501234567",
        city: "Київ",
        address1: "Відділення №1",
        country: "UA",
        npShippingEstimate: "95.00",
      } as OrderEntity["shippingAddress"],
    });
    const { container } = renderPanel({ order });

    const buttons = primaries(container);
    expect(buttons).toHaveLength(1);
    // Raw text: formatMoney's no-break space must survive on both sides.
    expect(buttons[0].textContent).toBe(
      dict.orderHistory.pay(formatMoney("998.00")),
    );
    expect(buttons[0].textContent).not.toContain(formatMoney("1093.00"));
    expect(
      screen.getByText(
        dict.order.deliveryBlock.npAtBranch.prepaidNote(formatMoney("95.00")),
        { normalizer: (text) => text },
      ),
    ).toBeInTheDocument();
  });

  it("offers «Оплачу при отриманні» with the on-delivery note when the delivery allows it", async () => {
    renderPanel({ order: unpaidOrder({ deliveryMethod: "NOVA_POSHTA" }) });

    const second = await screen.findByRole("button", {
      name: copy.payOnDelivery,
    });
    expect(second).toHaveAttribute("data-variant", "outline");
    expect(
      screen.getByText(dict.checkout.delivery.onDeliveryNote.NOVA_POSHTA),
    ).toBeInTheDocument();
  });

  it("offers no «Оплачу при отриманні» when the shop's matrix forbids it", async () => {
    const flag = { served: false };
    server.use(
      http.get("*/api/delivery/methods", () => {
        flag.served = true;
        return HttpResponse.json({
          data: makeDeliveryMethods({
            paymentMatrix: {
              NOVA_POSHTA: ["ONLINE", "INSTALLMENTS"],
              PICKUP: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
              COURIER: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
              OTHER: ["ON_DELIVERY"],
            },
          }),
        });
      }),
    );
    renderPanel({ order: unpaidOrder({ deliveryMethod: "NOVA_POSHTA" }) });

    await deliveryOptionsLoaded(flag);
    expect(switchButton()).not.toBeInTheDocument();
    expect(payButton()).toBeInTheDocument();
  });

  it("hides both buttons once the deadline has passed", () => {
    const { container } = renderPanel({
      order: unpaidOrder({
        paymentStatus: "FAILED",
        reservationExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      }),
    });

    expect(
      within(screen.getByTestId("order-payment-panel")).getByText(
        copy.deadlinePassed,
      ),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(primaries(container)).toHaveLength(0);
  });

  it("keeps «Оплатити» for a refused card with no deadline at all (auto-cancel off)", () => {
    renderPanel({
      order: unpaidOrder({
        paymentStatus: "FAILED",
        reservationExpiresAt: null,
      }),
    });
    expect(screen.getByText(copy.failedTitle)).toBeInTheDocument();
    expect(payButton()).toBeInTheDocument();
    // The server refuses the switch without a running deadline.
    expect(switchButton()).not.toBeInTheDocument();
  });

  it("says nothing once the order was switched to cash on delivery", () => {
    // The switch leaves a refused card's FAILED behind (TASK-2083).
    const { container } = renderPanel({
      order: unpaidOrder({
        paymentMethod: "ON_DELIVERY",
        paymentStatus: "FAILED",
      }),
    });
    expect(
      container.querySelector('[data-testid="order-payment-panel"]'),
    ).toBeNull();
  });

  describe("paying", () => {
    let submit: jest.SpyInstance;
    beforeEach(() => {
      sessionStorage.clear();
      submit = jest
        .spyOn(HTMLFormElement.prototype, "submit")
        .mockImplementation(() => {});
    });
    afterEach(() => submit.mockRestore());

    const handoff = {
      data: {
        paymentId: "payment-2",
        url: "https://provider.example/checkout",
        method: "POST",
        fields: { data: "D", signature: "S" },
      },
    };

    it("the account door opens a new attempt for the order id", async () => {
      let called: string | null = null;
      server.use(
        http.post("*/api/payments/orders/:orderId/checkout", ({ params }) => {
          called = String(params.orderId);
          return HttpResponse.json(handoff, { status: 201 });
        }),
      );
      const user = userEvent.setup();
      renderPanel({ order: unpaidOrder() });

      await user.click(payButton()!);

      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(called).toBe("order-1");
    });

    it("the guest door opens it by the link token", async () => {
      let token: string | null = null;
      server.use(
        http.post("*/api/payments/guest/:token/checkout", ({ params }) => {
          token = String(params.token);
          return HttpResponse.json(handoff, { status: 201 });
        }),
      );
      const user = userEvent.setup();
      renderPanel({ order: unpaidOrder(), guestToken: "token-1" });

      await user.click(payButton()!);

      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(token).toBe("token-1");
    });

    it("says the time is up on PAYMENT_CHECKOUT_RESERVATION_EXPIRED", async () => {
      server.use(
        http.post("*/api/payments/orders/:orderId/checkout", () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: "PAYMENT_CHECKOUT_RESERVATION_EXPIRED",
              message: "The reservation has expired",
            },
            { status: 409 },
          ),
        ),
      );
      const user = userEvent.setup();
      renderPanel({ order: unpaidOrder() });

      await user.click(payButton()!);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        copy.deadlinePassed,
      );
      expect(submit).not.toHaveBeenCalled();
    });
  });

  describe("«Оплачу при отриманні»", () => {
    /**
     * The panel under an order query, as every page mounts it — the switch must
     * refetch the order, and the refetched order (ON_DELIVERY) drops the panel.
     */
    function Harness({ onSwitched }: { onSwitched?: () => void }) {
      const { data } = useGetOrder("order-1");
      const order = data?.data;
      if (!order) return <p>loading</p>;
      return (
        <OrderPaymentPanel
          order={order}
          now={Date.now()}
          hasRecentAttempt={false}
          isAwaitingCallback={false}
          onSwitched={onSwitched}
        />
      );
    }

    function serveOrder(state: { switched: boolean; reads: number }) {
      server.use(
        http.get("*/api/orders/:id", () => {
          state.reads += 1;
          return HttpResponse.json(
            makeOrder(
              state.switched
                ? { paymentMethod: "ON_DELIVERY", paymentStatus: "FAILED" }
                : {
                    paymentMethod: "ONLINE",
                    paymentStatus: "FAILED",
                    reservationExpiresAt: in23(),
                  },
            ),
          );
        }),
      );
    }

    function renderHarness(onSwitched?: () => void) {
      return renderWithProviders(
        <>
          <Harness onSwitched={onSwitched} />
          <Toaster />
        </>,
        { auth: { isAuthenticated: true, accessToken: "token" } },
      );
    }

    it("switches, refetches the order, drops the panel and announces it", async () => {
      const state = { switched: false, reads: 0 };
      serveOrder(state);
      server.use(
        http.post("*/api/orders/:orderId/pay-on-delivery", () => {
          state.switched = true;
          return HttpResponse.json(
            makeOrder({
              paymentMethod: "ON_DELIVERY",
              paymentStatus: "FAILED",
            }),
          );
        }),
      );
      const onSwitched = jest.fn();
      const user = userEvent.setup();
      renderHarness(onSwitched);

      await user.click(
        await screen.findByRole("button", { name: copy.payOnDelivery }),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("order-payment-panel")).toBeNull(),
      );
      expect(state.reads).toBeGreaterThanOrEqual(2);
      expect(
        await screen.findByText(copy.payOnDeliveryDone),
      ).toBeInTheDocument();
      expect(onSwitched).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["PAY_ON_DELIVERY_DEADLINE_PASSED", 409, copy.deadlinePassed],
      ["DELIVERY_PAYMENT_NOT_ALLOWED", 400, copy.payOnDeliveryFailed],
      ["PAY_ON_DELIVERY_NOT_ONLINE", 409, copy.payOnDeliveryFailed],
    ] as const)("maps %s to a short sentence", async (code, status, text) => {
      serveOrder({ switched: false, reads: 0 });
      server.use(
        http.post("*/api/orders/:orderId/pay-on-delivery", () =>
          HttpResponse.json(
            { statusCode: status, error: code, message: "refused" },
            { status },
          ),
        ),
      );
      const user = userEvent.setup();
      renderHarness();

      await user.click(
        await screen.findByRole("button", { name: copy.payOnDelivery }),
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(text);
    });

    it("refetches on PAY_ON_DELIVERY_ALREADY_PAID instead of explaining", async () => {
      const state = { switched: false, reads: 0 };
      serveOrder(state);
      server.use(
        http.post("*/api/orders/:orderId/pay-on-delivery", () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: "PAY_ON_DELIVERY_ALREADY_PAID",
              message: "paid",
            },
            { status: 409 },
          ),
        ),
      );
      const user = userEvent.setup();
      renderHarness();

      await user.click(
        await screen.findByRole("button", { name: copy.payOnDelivery }),
      );

      await waitFor(() => expect(state.reads).toBeGreaterThanOrEqual(2));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("reads the order again when «Оплатити» is refused past the deadline", async () => {
      const state = { switched: false, reads: 0 };
      serveOrder(state);
      server.use(
        http.post("*/api/payments/orders/:orderId/checkout", () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: "PAYMENT_CHECKOUT_RESERVATION_EXPIRED",
              message: "expired",
            },
            { status: 409 },
          ),
        ),
      );
      const user = userEvent.setup();
      renderHarness();

      await user.click(
        await screen.findByRole("button", {
          name: dict.orderHistory.pay(formatMoney("998.00")),
        }),
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(
        copy.deadlinePassed,
      );
      await waitFor(() => expect(state.reads).toBeGreaterThanOrEqual(2));
    });

    it("switches a guest order by its link token", async () => {
      let token: string | null = null;
      server.use(
        http.post("*/api/orders/guest/:token/pay-on-delivery", ({ params }) => {
          token = String(params.token);
          return HttpResponse.json(makeOrder({ paymentMethod: "ON_DELIVERY" }));
        }),
      );
      const user = userEvent.setup();
      renderPanel({ order: unpaidOrder(), guestToken: "token-1" });

      await user.click(
        await screen.findByRole("button", { name: copy.payOnDelivery }),
      );

      await waitFor(() => expect(token).toBe("token-1"));
    });
  });
});

describe("OrderPaymentPanel — an attempt in flight", () => {
  it("lets a recent attempt win: «Підтверджуємо…», not a second «Оплатити»", () => {
    renderPanel({
      order: unpaidOrder(),
      hasRecentAttempt: true,
      isAwaitingCallback: true,
    });

    expect(screen.getByText(copy.pendingTitle)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("gives the full unpaid panel back once the wait is over and the deadline still runs", async () => {
    renderPanel({
      order: unpaidOrder(),
      hasRecentAttempt: true,
      isAwaitingCallback: false,
    });

    expect(
      screen.getByRole("heading", {
        name: dict.orderHistory.awaitingPayment(23),
      }),
    ).toBeInTheDocument();
    expect(payButton()).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: copy.payOnDelivery }),
    ).toBeInTheDocument();
    expect(retryButton()).toBeNull();
  });

  it("offers nothing to press once the deadline has passed, wait over or not", () => {
    renderPanel({
      order: unpaidOrder({
        reservationExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      }),
      hasRecentAttempt: true,
      isAwaitingCallback: false,
    });

    expect(screen.getByText(copy.deadlinePassed)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers an outline retry when the callback never arrived", () => {
    renderPanel({
      order: unpaidOrder({ status: "CONFIRMED" }),
      hasRecentAttempt: true,
      isAwaitingCallback: false,
    });

    expect(screen.getByText(copy.slowTitle)).toBeInTheDocument();
    expect(retryButton()).toHaveAttribute("data-variant", "outline");
  });

  it("says nothing at all to a cash-on-delivery shopper who never went off to pay", () => {
    const { container } = renderPanel({
      order: unpaidOrder({ paymentMethod: "ON_DELIVERY", status: "CONFIRMED" }),
    });

    expect(
      container.querySelector('[data-testid="order-payment-panel"]'),
    ).toBeNull();
  });
});

describe("OrderPaymentPanel — a closed order (TASK-407)", () => {
  it.each(["CANCELLED", "REFUNDED"] as const)(
    "hides the failed-payment buttons on a %s order and says the order is cancelled",
    (orderStatus) => {
      renderPanel({
        order: unpaidOrder({ paymentStatus: "FAILED", status: orderStatus }),
      });

      expect(screen.getByText(copy.orderCancelledTitle)).toBeInTheDocument();
      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(screen.queryByText(copy.failedTitle)).not.toBeInTheDocument();
    },
  );

  it.each(["CANCELLED", "REFUNDED"] as const)(
    "hides the slow-callback retry on a %s order too — both branches, not one",
    (orderStatus) => {
      renderPanel({
        order: unpaidOrder({ status: orderStatus }),
        hasRecentAttempt: true,
        isAwaitingCallback: false,
      });

      expect(screen.getByText(copy.orderCancelledTitle)).toBeInTheDocument();
      expect(retryButton()).not.toBeInTheDocument();
      expect(screen.queryByText(copy.slowTitle)).not.toBeInTheDocument();
    },
  );

  it("hides the buttons on a DELIVERED order and does not call it cancelled", () => {
    renderPanel({
      order: unpaidOrder({ paymentStatus: "FAILED", status: "DELIVERED" }),
    });

    expect(screen.getByText(copy.orderClosedTitle)).toBeInTheDocument();
    expect(
      screen.queryByText(copy.orderCancelledTitle),
    ).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("stays silent on a DELIVERED cash-on-delivery order — nothing to report", () => {
    const { container } = renderPanel({
      order: unpaidOrder({ paymentMethod: "ON_DELIVERY", status: "DELIVERED" }),
    });

    expect(
      container.querySelector('[data-testid="order-payment-panel"]'),
    ).toBeNull();
  });

  it("still reports a PAID payment on a cancelled order — the money is the money", () => {
    renderPanel({
      order: unpaidOrder({ paymentStatus: "PAID", status: "CANCELLED" }),
    });

    expect(screen.getByText(copy.paidTitle)).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("still reports a REFUNDED payment on a cancelled order", () => {
    renderPanel({
      order: unpaidOrder({ paymentStatus: "REFUNDED", status: "CANCELLED" }),
    });

    expect(screen.getByText(copy.refundedTitle)).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

/**
 * R2 A4 (TASK-2047 / TASK-2340): a prepaid order. Part of the money came in
 * (the operator recorded it), the rest is paid on delivery or by transfer — an
 * online attempt would charge the whole total again, so the API refuses it and
 * the panel offers none.
 */
describe("OrderPaymentPanel — a partly paid order (R2 A4)", () => {
  const partial = (overrides: Partial<OrderEntity>) =>
    unpaidOrder({ paymentStatus: "PARTIALLY_PAID", ...overrides });

  it("says «Сплачено X з Y» and offers no way to pay", () => {
    renderPanel({
      order: partial({
        status: "CONFIRMED",
        paidKop: 50_000,
        total: "1200.00",
        balanceKop: 70_000,
      }),
    });

    expect(screen.getByText(copy.partiallyPaidTitle)).toBeInTheDocument();
    expect(
      screen.getByText(
        copy.partiallyPaidBody(
          formatMoney("500.00"),
          formatMoney("1200.00"),
          formatMoney("700.00"),
        ),
        // formatMoney groups with a no-break space; the default normalizer
        // would turn it into a plain one on the page side only.
        { normalizer: (text) => text },
      ),
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  // TASK-2544: the balance is the server's, as the admin shows it — a return
  // credit is netted out, never recomputed as total − paid.
  it("shows the server balance, not total − paid, after a return credit", () => {
    renderPanel({
      order: partial({
        status: "DELIVERED",
        paidKop: 40_000,
        total: "1000.00",
        balanceKop: 30_000,
      }),
    });

    const text = screen.getByTestId("order-payment-panel").textContent;
    expect(text).toContain(`Залишок ${formatMoney("300.00")}`);
    expect(text).not.toContain(formatMoney("600.00"));
  });

  it("says no «Залишок» when the server owes nothing more", () => {
    renderPanel({
      order: partial({
        status: "DELIVERED",
        paidKop: 70_000,
        total: "1000.00",
        balanceKop: 0,
      }),
    });

    expect(
      screen.getByText(
        copy.partiallyPaidBodyNoRest(
          formatMoney("700.00"),
          formatMoney("1000.00"),
        ),
        { normalizer: (text) => text },
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("order-payment-panel").textContent).not.toContain(
      "Залишок",
    );
  });

  it("says no «Залишок» on a cancelled order — nothing is owed there", () => {
    renderPanel({
      order: partial({
        status: "CANCELLED",
        // The server balance is negative: the shop owes the 400 back.
        paidKop: 40_000,
        total: "1000.00",
        balanceKop: -40_000,
      }),
    });

    expect(
      screen.getByText(
        copy.partiallyPaidBodyNoRest(
          formatMoney("400.00"),
          formatMoney("1000.00"),
        ),
        { normalizer: (text) => text },
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("order-payment-panel").textContent).not.toContain(
      "Залишок",
    );
  });

  it("offers no «Оплатити» even with the reservation still running", () => {
    renderPanel({
      order: partial({ paidKop: 1, total: "10.00", balanceKop: 999 }),
      hasRecentAttempt: true,
      isAwaitingCallback: false,
    });

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
