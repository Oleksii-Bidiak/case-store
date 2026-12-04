import { useState } from "react";
import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { getGetCartQueryKey } from "@/entities/cart";
import {
  GUEST_ORDER_PLACED_PARAM,
  toDeliveryPayload,
  useCheckout,
} from "./use-checkout";
import { toDeliveryOptions } from "./delivery";
import { makeDeliveryMethods } from "@/shared/test/msw-handlers";
import type { CheckoutFormValues } from "./checkout-schema";

// next/navigation is unavailable under jsdom — mock the router. Names are
// `mock`-prefixed so jest allows them inside the hoisted factory.
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

const VALUES: CheckoutFormValues = {
  firstName: "Олег",
  lastName: "Коваль",
  phone: "+380501234567",
  deliveryMethod: "NOVA_POSHTA",
  city: "м. Київ, Київська обл.",
  npCityRef: "city-ref-1",
  deliveryAddress: "Відділення №1",
  npWarehouseRef: "wh-ref-1",
  notes: "",
  email: "",
  paymentMethod: "ON_DELIVERY",
};

/**
 * Minimal harness: one button that submits a fixed, already-valid form, and the
 * hook's `errorMessage` rendered as-is. The whole point of this suite is what
 * that string says — the full form is `checkout-view.test.tsx`'s job.
 */
function Harness({ values = VALUES }: { values?: CheckoutFormValues }) {
  const { submitOrder, errorMessage } = useCheckout({ isGuest: false });
  return (
    <div>
      <button type="button" onClick={() => void submitOrder(values)}>
        submit
      </button>
      {errorMessage && <p role="alert">{errorMessage}</p>}
    </div>
  );
}

/** Reject order creation with the API's own envelope. */
function createOrderFails(status: number, message?: string) {
  server.use(
    http.post("*/api/orders", () =>
      HttpResponse.json({ statusCode: status, message }, { status }),
    ),
  );
}

describe("useCheckout — order-creation failures (TASK-402)", () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  // TASK-1984 (forms Rule 6b): an uncoded 400 is English — the shopper reads
  // the localized sentence, never the server's.
  it("never shows the API's English sentence on an uncoded 400", async () => {
    createOrderFails(
      400,
      "Contact details (name, email, phone) are required to order without an account",
    );
    const user = userEvent.setup();
    renderWithProviders(<Harness />, authed);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(await screen.findByText(dict.checkout.error400)).toBeInTheDocument();
    expect(screen.queryByText(/Contact details/)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  // TASK-2442: a cart line refused at order time — the server's sentence names
  // the product, and the cart is refetched to show the line as it is now. The
  // 409 (a racing order took the last units) is the same refusal, not a failure.
  it.each([
    [
      400,
      "PRODUCT_UNAVAILABLE",
      "Товар «Чохол iPhone 15 Pro» більше не продається — приберіть його з кошика",
    ],
    [
      409,
      "INSUFFICIENT_STOCK",
      "Товар «Чохол iPhone 15 Pro» щойно закінчився — приберіть його з кошика",
    ],
  ])(
    "shows the server's sentence on %i %s and refetches the cart",
    async (status, error, message) => {
      server.use(
        http.post("*/api/orders", () =>
          HttpResponse.json(
            {
              statusCode: status,
              error,
              message,
              lines: [
                {
                  productId: "p1",
                  name: "Чохол iPhone 15 Pro",
                  reason:
                    error === "PRODUCT_UNAVAILABLE" ? "UNAVAILABLE" : error,
                },
              ],
            },
            { status },
          ),
        ),
      );
      const user = userEvent.setup();
      const { queryClient } = renderWithProviders(<Harness />, authed);
      const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

      await user.click(screen.getByRole("button", { name: "submit" }));

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByText(dict.common.genericError)).toBeNull();
      expect(screen.queryByText(dict.checkout.error400)).toBeNull();
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: getGetCartQueryKey(),
      });
      expect(mockPush).not.toHaveBeenCalled();
    },
  );

  // The delivery refusals are written for the shopper (`order.errors.ts`).
  it("shows a DELIVERY_* refusal's own Ukrainian sentence", async () => {
    server.use(
      http.post("*/api/orders", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "DELIVERY_PICKUP_POINT_UNAVAILABLE",
            message: "Цей пункт самовивозу більше не працює — оберіть інший",
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<Harness />, authed);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(
      await screen.findByText(
        "Цей пункт самовивозу більше не працює — оберіть інший",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the ValidationPipe's English list off the page", async () => {
    server.use(
      http.post("*/api/orders", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message: [
              "phone must be a valid phone number",
              "city should not be empty",
            ],
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<Harness />, authed);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(await screen.findByText(dict.checkout.error400)).toBeInTheDocument();
    expect(screen.queryByText(/phone must be a valid phone number/)).toBeNull();
  });

  it("falls back to the localized constant when the 400 carries no message", async () => {
    createOrderFails(400);
    const user = userEvent.setup();
    renderWithProviders(<Harness />, authed);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(await screen.findByText(dict.checkout.error400)).toBeInTheDocument();
  });

  it("keeps the generic message for a 5xx — that body is not shopper copy", async () => {
    createOrderFails(500, "Internal server error");
    const user = userEvent.setup();
    renderWithProviders(<Harness />, authed);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(
      await screen.findByText(dict.common.genericError),
    ).toBeInTheDocument();
    expect(screen.queryByText("Internal server error")).toBeNull();
  });

  // TASK-2521: a double click or a second tab — the server already turned this
  // cart into an order. Not a generic failure: point the shopper to the order.
  // The cart is left alone — refetched empty, CheckoutView's empty-cart guard
  // would replace the page with /cart and the sentence would never be read.
  it.each([
    [409, "CART_ALREADY_ORDERED"],
    [400, "CART_EMPTY"],
  ])(
    "points to orders or the cart on %i %s, without refetching the cart",
    async (status, error) => {
      server.use(
        http.post("*/api/orders", () =>
          HttpResponse.json(
            { statusCode: status, error, message: "Cart is gone" },
            { status },
          ),
        ),
      );
      const user = userEvent.setup();
      const { queryClient } = renderWithProviders(<Harness />, authed);
      const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");

      await user.click(screen.getByRole("button", { name: "submit" }));

      expect(
        await screen.findByText(dict.checkout.errorCartAlreadyOrdered),
      ).toBeInTheDocument();
      expect(screen.queryByText(dict.common.genericError)).toBeNull();
      expect(invalidateSpy).not.toHaveBeenCalledWith({
        queryKey: getGetCartQueryKey(),
      });
      expect(mockPush).not.toHaveBeenCalled();
    },
  );
});

// TASK-2543 (SF-CHK-57): a promo code the server refuses at order time — used up,
// expired, below its minimum. The shopper reads why, and how to order without
// it, instead of the generic failure (409) or the «товари недоступні» one (400).
describe("useCheckout — promo code refusals (TASK-2543)", () => {
  function OutcomeHarness() {
    const { submitOrder, errorMessage } = useCheckout({ isGuest: false });
    const [outcome, setOutcome] = useState<string>("none");
    return (
      <div>
        <button
          type="button"
          onClick={() => void submitOrder(VALUES).then(setOutcome)}
        >
          submit
        </button>
        <p data-testid="outcome">{outcome}</p>
        {errorMessage && <p role="alert">{errorMessage}</p>}
      </div>
    );
  }

  beforeEach(() => {
    mockPush.mockClear();
  });

  // Literal texts, not a dictionary lookup: a code wired to the wrong sentence
  // must fail here. The per-customer limit counts the phone too, so its text
  // never claims "you" used it (SF-CHK-57: a guest on a shared phone).
  it.each([
    [400, "DISCOUNT_NOT_FOUND", "Такого промокоду не існує."],
    [400, "DISCOUNT_INACTIVE", "Цей промокод більше не діє."],
    [409, "DISCOUNT_INACTIVE", "Цей промокод більше не діє."],
    [400, "DISCOUNT_NOT_STARTED", "Цей промокод ще не активний."],
    [400, "DISCOUNT_EXPIRED", "Термін дії промокоду закінчився."],
    [
      400,
      "DISCOUNT_MIN_SPEND_NOT_MET",
      "Сума замовлення не досягає мінімуму для цього промокоду.",
    ],
    [
      409,
      "DISCOUNT_MAX_REDEMPTIONS_REACHED",
      "Ліміт використань цього промокоду вичерпано.",
    ],
    [
      409,
      "DISCOUNT_USER_LIMIT_REACHED",
      "Цей промокод уже використано для вашого акаунта або номера телефону.",
    ],
  ])(
    "explains a %i %s and how to order without the code",
    async (status, error, text) => {
      server.use(
        http.post("*/api/orders", () =>
          HttpResponse.json(
            { statusCode: status, error, message: "Discount refused" },
            { status },
          ),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(<OutcomeHarness />, authed);

      await user.click(screen.getByRole("button", { name: "submit" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        `${text} ${dict.checkout.errorPromoRefusedHint}`,
      );
      await waitFor(() =>
        expect(screen.getByTestId("outcome")).toHaveTextContent(
          "promo-refused",
        ),
      );
      expect(screen.queryByText(dict.common.genericError)).toBeNull();
      expect(screen.queryByText(dict.checkout.error400)).toBeNull();
      expect(mockPush).not.toHaveBeenCalled();
    },
  );
});

// TASK-646 / TASK-1097. What each delivery branch puts on `CreateOrderDto`.
describe("toDeliveryPayload — the delivery half of the order, by method", () => {
  const options = toDeliveryOptions(makeDeliveryMethods());

  it("sends Nova Poshta with the directory refs", () => {
    expect(toDeliveryPayload(VALUES, options)).toEqual({
      deliveryMethod: "NOVA_POSHTA",
      shippingAddress: expect.objectContaining({
        city: "м. Київ, Київська обл.",
        address1: "Відділення №1",
        country: "UA",
        npCityRef: "city-ref-1",
        npWarehouseRef: "wh-ref-1",
        npWarehouseName: "Відділення №1",
      }),
    });
  });

  it("omits deliveryMethod and every NP ref on the manual path, so the server infers OTHER", () => {
    const payload = toDeliveryPayload(
      {
        ...VALUES,
        npManual: true,
        city: "Ромни",
        npCityRef: "",
        npWarehouseRef: "",
        deliveryAddress: "вул. Соборна, 5",
      },
      options,
    );
    expect(payload).not.toHaveProperty("deliveryMethod");
    expect(payload.shippingAddress).toEqual({
      firstName: "Олег",
      lastName: "Коваль",
      phone: "+380501234567",
      country: "UA",
      city: "Ромни",
      address1: "вул. Соборна, 5",
    });
  });

  it("sends the pickup point id with the point's own city and address", () => {
    expect(
      toDeliveryPayload(
        { ...VALUES, deliveryMethod: "PICKUP", pickupPointId: "pp-1" },
        options,
      ),
    ).toEqual({
      deliveryMethod: "PICKUP",
      pickupPointId: "pp-1",
      shippingAddress: expect.objectContaining({
        city: "Київ",
        address1: "вул. Хрещатик, 22",
      }),
    });
  });

  it("sends the courier's city and «вулиця, буд, кв.» as address1, without NP refs", () => {
    const payload = toDeliveryPayload(
      {
        ...VALUES,
        deliveryMethod: "COURIER",
        courierStreet: "вул. Велика Васильківська",
        courierHouse: "10",
        courierApartment: "4",
      },
      options,
    );
    expect(payload.deliveryMethod).toBe("COURIER");
    expect(payload.shippingAddress).toMatchObject({
      city: "Київ",
      address1: "вул. Велика Васильківська, 10, кв. 4",
    });
    expect(payload.shippingAddress).not.toHaveProperty("npCityRef");
  });

  it("sends «інша доставка» with the typed city and address", () => {
    const payload = toDeliveryPayload(
      {
        ...VALUES,
        deliveryMethod: "OTHER",
        city: "Ужгород",
        deliveryAddress: "Укрпошта, індекс 88000",
      },
      options,
    );
    expect(payload.deliveryMethod).toBe("OTHER");
    expect(payload.shippingAddress).toMatchObject({
      city: "Ужгород",
      address1: "Укрпошта, індекс 88000",
    });
    expect(payload.shippingAddress).not.toHaveProperty("npCityRef");
  });
});

// TASK-650. The server stamps `reservationExpiresAt` — the 30-minute window after
// which an unpaid online order's stock is released — only when the create call
// itself says ONLINE / INSTALLMENTS. Omitted, it stores ON_DELIVERY, so for as
// long as the storefront did not send the field no reservation ever expired.
describe("useCheckout — the payment method travels on the create call (TASK-650)", () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  // TASK-2082: a handoff that failed says so on the confirmation page —
  // `?payment=handoff-failed` — instead of the reason dying with this hook.
  it.each([
    ["ON_DELIVERY", "ON_DELIVERY", "/orders/order-1/confirmation"],
    ["ONLINE", "ONLINE", "/orders/order-1/confirmation?payment=handoff-failed"],
    [
      "INSTALLMENTS",
      "INSTALLMENTS",
      "/orders/order-1/confirmation?payment=handoff-failed",
    ],
  ] as const)(
    "sends paymentMethod %s when the shopper picks %s",
    async (expected, picked, route) => {
      let orderBody: Record<string, unknown> | null = null;
      server.use(
        http.post("*/api/orders", async ({ request }) => {
          orderBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            { data: { id: "order-1" } },
            { status: 201 },
          );
        }),
        // The handoff is not under test here; failing it keeps the browser on
        // the page and ends the flow on the confirmation route.
        http.post("*/api/payments/orders/:orderId/checkout", () =>
          HttpResponse.json({ message: "unavailable" }, { status: 503 }),
        ),
      );
      const user = userEvent.setup();
      renderWithProviders(
        <Harness values={{ ...VALUES, paymentMethod: picked }} />,
        authed,
      );

      await user.click(screen.getByRole("button", { name: "submit" }));

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith(route));
      expect(orderBody).toMatchObject({ paymentMethod: expected });
    },
  );
});

describe("useCheckout — the guest's order token (TASK-679, TASK-1999)", () => {
  function GuestHarness({ values = VALUES }: { values?: CheckoutFormValues }) {
    const { submitOrder, placedOrder, guestAccessToken, isOrderSubmitted } =
      useCheckout({ isGuest: true });
    return (
      <div>
        <button
          type="button"
          onClick={() =>
            void submitOrder({ ...values, email: "guest@example.com" })
          }
        >
          submit
        </button>
        {placedOrder && <p data-testid="placed">{placedOrder.id}</p>}
        <p data-testid="token">{guestAccessToken ?? "none"}</p>
        <p data-testid="submitted">{String(isOrderSubmitted)}</p>
      </div>
    );
  }

  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("replaces the checkout with the guest's full order page — and stores the token nowhere", async () => {
    const token = "a".repeat(64);
    server.use(
      http.post("*/api/orders", () =>
        HttpResponse.json(
          { data: { id: "order-9", guestAccessToken: token } },
          { status: 201 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<GuestHarness />);

    await user.click(screen.getByRole("button", { name: "submit" }));

    // `replace`, not `push`: «Назад» from the order page must not land on a
    // checkout whose cart the order has just emptied.
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        `/orders/guest/${token}?${GUEST_ORDER_PLACED_PARAM}=1`,
      ),
    );
    expect(mockPush).not.toHaveBeenCalled();
    // The empty-cart guard already sees the order as submitted (TASK-119),
    // and no in-place panel is drawn under the navigation.
    expect(screen.getByTestId("submitted")).toHaveTextContent("true");
    expect(screen.queryByTestId("placed")).toBeNull();
    const stored = [
      ...Object.values({ ...window.localStorage }),
      ...Object.values({ ...window.sessionStorage }),
    ].join("|");
    expect(stored).not.toContain(token);
  });

  it("keeps the in-place panel when the create response carries no token", async () => {
    const user = userEvent.setup();
    renderWithProviders(<GuestHarness />);

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(await screen.findByTestId("placed")).toBeInTheDocument();
    expect(screen.getByTestId("token")).toHaveTextContent("none");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("keeps the in-place panel when the payment handoff failed, so its alert is not lost", async () => {
    const token = "b".repeat(64);
    server.use(
      http.post("*/api/orders", () =>
        HttpResponse.json(
          { data: { id: "order-9", guestAccessToken: token } },
          { status: 201 },
        ),
      ),
      http.post("*/api/payments/orders/:orderId/checkout", () =>
        HttpResponse.json({ message: "unavailable" }, { status: 503 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <GuestHarness values={{ ...VALUES, paymentMethod: "ONLINE" }} />,
    );

    await user.click(screen.getByRole("button", { name: "submit" }));

    expect(await screen.findByTestId("placed")).toHaveTextContent("order-9");
    expect(screen.getByTestId("token")).toHaveTextContent(token);
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
