import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { formatKop } from "@/shared/lib";
import type { OrderCopyDraftEntity } from "@/entities/order";
import { OrderCreateForm } from "./order-create-form";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const t = dict.orderCreate;
const SOURCE = "7c1e9a42-0000-4000-8000-000000000001";
const RETURN = "a3f08d12-0000-4000-8000-000000000002";
const PRODUCT = "550e8400-e29b-41d4-a716-446655440010";

/** The returned line costs 549.00 today; «Інша доставка» adds nothing yet. */
function draft(
  overrides: Partial<OrderCopyDraftEntity> = {},
): OrderCopyDraftEntity {
  return {
    sourceOrderId: SOURCE,
    sourceOrderNumber: 10045,
    sourceStatus: "DELIVERED",
    canCancelOriginal: false,
    userId: null,
    customer: null,
    contact: { name: "Олена Коваль", phone: "380501234567", email: null },
    paymentMethod: "ON_DELIVERY",
    deliveryMethod: "OTHER",
    pickupPointId: null,
    shippingAddress: {
      firstName: "Олена",
      lastName: "Коваль",
      phone: "+380501234567",
      city: "Львів",
      address1: "вул. Городоцька, 5",
      postalCode: null,
      npCityRef: null,
      npWarehouseRef: null,
    },
    shippingCost: null,
    notes: null,
    items: [
      {
        productId: PRODUCT,
        productName: "Чохол iPhone 15",
        sku: null,
        price: "549.00",
        quantity: 1,
        stock: 3,
      },
    ],
    dropped: [],
    heldKop: 0,
    replacementOfReturnId: RETURN,
    offsetKop: 54900,
    ...overrides,
  } as OrderCopyDraftEntity;
}

const field = (name: string) =>
  document.getElementById(`order-create-${name}`) as HTMLInputElement;

const plain = (value: string | null | undefined) =>
  (value ?? "").replace(/\s/g, " ");

/** The value beside a «Підсумок» label. */
const summaryValue = (label: string) =>
  plain(screen.getByText(label).nextElementSibling?.textContent);

function capturePost(): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  server.use(
    http.post("*/api/admin/orders", async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({
        data: { id: "11111111-2222-3333-4444-555555555555" },
        meta: { accessUrl: null },
      });
    }),
  );
  return bodies;
}

const ready = () =>
  waitFor(() => expect(field("contactFirstName")).toHaveValue("Олена"));

/** TASK-2049: «Заміна із заліком» — the create form started from a return. */
describe("OrderCreateForm — a replacement for a return (TASK-2049)", () => {
  it("names the return and the original, with no «Скасувати #старе»", async () => {
    renderWithProviders(<OrderCreateForm copyDraft={draft()} />);
    await ready();

    expect(
      screen.getByRole("link", { name: t.replacementReturnLink }),
    ).toHaveAttribute("href", `/returns/${RETURN}`);
    expect(
      screen.getByRole("link", {
        name: t.replacementOriginalLink("#10045"),
      }),
    ).toHaveAttribute("href", `/orders/${SOURCE}`);
    expect(screen.queryByRole("checkbox", { name: /Скасувати/ })).toBeNull();
    expect(screen.queryByText(t.copyHeading("#10045"))).toBeNull();
  });

  it("an equal replacement leaves nothing to pay and is sent as a replacement", async () => {
    const user = userEvent.setup();
    const bodies = capturePost();
    renderWithProviders(<OrderCreateForm copyDraft={draft()} />);
    await ready();

    expect(summaryValue(t.summaryOffset)).toBe(plain(`−${formatKop(54900)}`));
    expect(summaryValue(t.summaryToPay)).toBe(plain(formatKop(0)));
    expect(screen.queryByText(t.replacementCheaper)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: t.submit }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      replacementOfReturnId: RETURN,
      items: [{ productId: PRODUCT, quantity: 1 }],
    });
    expect(bodies[0]).not.toHaveProperty("copyOfOrderId");
    expect(bodies[0]).not.toHaveProperty("cancelOriginal");
  });

  it("a dearer replacement leaves the difference to pay", async () => {
    renderWithProviders(
      <OrderCreateForm copyDraft={draft({ offsetKop: 40000 })} />,
    );
    await ready();

    expect(summaryValue(t.summaryOffset)).toBe(plain(`−${formatKop(40000)}`));
    expect(summaryValue(t.summaryToPay)).toBe(plain(formatKop(14900)));
    expect(screen.getByRole("button", { name: t.submit })).toBeEnabled();
  });

  it("a cheaper replacement is warned about and cannot be submitted", async () => {
    renderWithProviders(
      <OrderCreateForm copyDraft={draft({ offsetKop: 60000 })} />,
    );
    await ready();

    expect(screen.getByText(t.replacementCheaper)).toBeVisible();
    expect(summaryValue(t.summaryOffset)).toBe(plain(`−${formatKop(54900)}`));
    expect(summaryValue(t.summaryToPay)).toBe(plain(formatKop(0)));
    expect(screen.getByRole("button", { name: t.submit })).toBeDisabled();
  });

  it.each([
    ["REPLACEMENT_CHEAPER_UNSUPPORTED", t.replacementCheaper],
    ["RETURN_REPLACEMENT_EXISTS", t.replacementExists],
    ["RETURN_NOT_REPLACEABLE", t.replacementNotReplaceable],
    ["ORDER_COPY_CUSTOMER_CHANGED", t.replacementCustomerChanged],
  ])("words a refused create (%s)", async (code, message) => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/admin/orders", () =>
        HttpResponse.json(
          { statusCode: 409, error: code, message: "refused" },
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(<OrderCreateForm copyDraft={draft()} />);
    await ready();

    await user.click(screen.getByRole("button", { name: t.submit }));

    expect(await screen.findByText(message)).toBeVisible();
  });

  it("re-seeds for another return of the same original", async () => {
    const OTHER_RETURN = "b4a19e23-0000-4000-8000-000000000003";
    const { rerender } = renderWithProviders(
      <OrderCreateForm copyDraft={draft()} />,
    );
    await ready();

    rerender(
      <OrderCreateForm
        copyDraft={draft({
          replacementOfReturnId: OTHER_RETURN,
          contact: {
            name: "Ірина Мельник",
            phone: "380671112233",
            email: null,
          },
          shippingAddress: {
            ...draft().shippingAddress!,
            firstName: "Ірина",
            lastName: "Мельник",
          },
          items: [{ ...draft().items[0], price: "799.00" }],
          offsetKop: 79900,
        })}
      />,
    );

    await waitFor(() => expect(field("contactFirstName")).toHaveValue("Ірина"));
    expect(summaryValue(t.summaryOffset)).toBe(plain(`−${formatKop(79900)}`));
    expect(summaryValue(t.summaryToPay)).toBe(plain(formatKop(0)));
  });

  it("a plain copy shows neither the offset nor «До сплати»", async () => {
    renderWithProviders(
      <OrderCreateForm
        copyDraft={draft({
          replacementOfReturnId: undefined,
          offsetKop: undefined,
        })}
      />,
    );
    await ready();

    expect(screen.queryByText(t.summaryOffset)).not.toBeInTheDocument();
    expect(screen.queryByText(t.summaryToPay)).not.toBeInTheDocument();
  });
});
