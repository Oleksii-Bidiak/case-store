import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import {
  getAdminOrderMoneyControllerGetQueryKey,
  type OrderEntity,
} from "@/entities/order";
import { getAdminDashboardControllerGetNeedsActionQueryKey } from "@/entities/dashboard";
import { OrderParcelRefusalAction } from "./order-parcel-refusal-action";

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const d = dict.orders;
const ORDER_ID = "order-1";
/** The lock token the allowed-transitions read hands out. */
const LOCK_TOKEN = "2026-11-20T09:30:00.000Z";

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  server.use(
    http.get("*/api/admin/orders/:orderId/allowed-transitions", () =>
      HttpResponse.json({
        data: {
          current: "SHIPPED",
          allowed: ["DELIVERED", "CANCELLED"],
          updatedAt: LOCK_TOKEN,
        },
      }),
    ),
  );
});

function renderAction(
  status: OrderEntity["status"] = "SHIPPED",
  permissions: string[] = ["orders:write"],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = jest.spyOn(queryClient, "invalidateQueries");
  renderWithProviders(
    <OrderParcelRefusalAction order={{ id: ORDER_ID, status }} />,
    { auth: { permissions }, queryClient },
  );
  return { invalidate };
}

/** Records every body the endpoint received; answers with `reply`. */
function stubRefusal(reply: () => Response) {
  const bodies: unknown[] = [];
  server.use(
    http.post(
      "*/api/admin/orders/:orderId/parcel-refused",
      async ({ request }) => {
        bodies.push(await request.json());
        return reply();
      },
    ),
  );
  return bodies;
}

const button = () =>
  screen.getByRole("button", { name: d.parcelRefusalAction });
const invalidatedKeys = (spy: jest.SpyInstance) =>
  spy.mock.calls.map(
    ([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey[0],
  );

/** Opens the dialog once the lock token has arrived. */
async function openDialog() {
  await waitFor(() => expect(button()).toBeEnabled());
  await userEvent.click(button());
  return screen.findByRole("dialog");
}

const submit = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: d.parcelRefusalSubmit });
const reason = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole("radio", { name });
const note = (dialog: HTMLElement) =>
  within(dialog).getByRole("textbox", { name: d.parcelRefusalNoteLabel });

describe("OrderParcelRefusalAction (TASK-2050)", () => {
  it("is absent without orders:write", () => {
    renderAction("SHIPPED", ["orders:read"]);
    expect(
      screen.queryByRole("button", { name: d.parcelRefusalAction }),
    ).not.toBeInTheDocument();
  });

  it.each([
    "PENDING",
    "CONFIRMED",
    "PROCESSING",
    "DELIVERED",
    "CANCELLED",
  ] as const)(
    "is absent on a %s order — only a shipped parcel can be refused",
    (status) => {
      renderAction(status);
      expect(
        screen.queryByRole("button", { name: d.parcelRefusalAction }),
      ).not.toBeInTheDocument();
    },
  );

  it("says plainly what happens to the order, the stock and the money", async () => {
    renderAction();
    const dialog = await openDialog();

    expect(dialog).toHaveAccessibleName(d.parcelRefusalTitle);
    expect(dialog).toHaveTextContent(d.parcelRefusalDescription);
    // The stock comes back through the existing action, named as the card
    // names it, and the money as the «Оплата» block names it.
    expect(d.parcelRefusalDescription).toContain("буде скасовано");
    expect(d.parcelRefusalDescription).toContain(`«${d.parcelReturnAction}»`);
    expect(d.parcelRefusalDescription).toContain(`«${d.owedToCustomerChip}»`);
    expect(dialog).toHaveTextContent(d.parcelRefusalNoteHint);
  });

  it("does not submit without a reason, and says which field is missing", async () => {
    const bodies = stubRefusal(() => HttpResponse.json({ data: {} }));
    renderAction();
    const dialog = await openDialog();

    await userEvent.click(submit(dialog));

    expect(
      await within(dialog).findByText(d.parcelRefusalReasonRequired),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radiogroup", {
        name: d.parcelRefusalReasonLegend,
      }),
    ).toBeInvalid();
    expect(bodies).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("cancel closes the dialog and sends nothing", async () => {
    const bodies = stubRefusal(() => HttpResponse.json({ data: {} }));
    renderAction();
    const dialog = await openDialog();

    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(bodies).toHaveLength(0);
  });

  it("posts the reason, the trimmed note and the lock token, then re-reads everything the refusal moved", async () => {
    const bodies = stubRefusal(() =>
      HttpResponse.json({ data: { id: ORDER_ID } }),
    );
    const { invalidate } = renderAction();
    const dialog = await openDialog();

    await userEvent.click(
      reason(dialog, d.parcelRefusalReasonLabels.NOT_PICKED_UP),
    );
    await userEvent.type(note(dialog), "  доставка туди й назад — 180 ₴  ");
    await userEvent.click(submit(dialog));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.parcelRefusalDone),
    );
    expect(bodies).toEqual([
      {
        reason: "NOT_PICKED_UP",
        note: "доставка туди й назад — 180 ₴",
        expectedUpdatedAt: LOCK_TOKEN,
      },
    ]);
    expect(invalidatedKeys(invalidate)).toEqual(
      expect.arrayContaining([
        `/api/admin/orders`,
        `/api/admin/orders/${ORDER_ID}`,
        `/api/admin/orders/${ORDER_ID}/history`,
        `/api/admin/orders/${ORDER_ID}/allowed-transitions`,
        getAdminOrderMoneyControllerGetQueryKey(ORDER_ID)[0],
        getAdminDashboardControllerGetNeedsActionQueryKey()[0],
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("does not send a blank note as text", async () => {
    const bodies = stubRefusal(() =>
      HttpResponse.json({ data: { id: ORDER_ID } }),
    );
    renderAction();
    const dialog = await openDialog();

    await userEvent.click(
      reason(dialog, d.parcelRefusalReasonLabels.REFUSED_AT_PICKUP),
    );
    await userEvent.type(note(dialog), "   ");
    await userEvent.click(submit(dialog));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(bodies).toEqual([
      { reason: "REFUSED_AT_PICKUP", expectedUpdatedAt: LOCK_TOKEN },
    ]);
  });

  it("caps the note at 500 characters", async () => {
    renderAction();
    const dialog = await openDialog();
    expect(note(dialog)).toHaveAttribute("maxlength", "500");
  });

  it.each([
    ["ORDER_STALE", dict.orderStatus.conflict.ORDER_STALE],
    ["ORDER_NOT_SHIPPED", d.parcelRefusalNotShipped],
  ])(
    "409 %s → its own message, the dialog closes and the order is re-read",
    async (code, text) => {
      stubRefusal(() =>
        HttpResponse.json(
          { statusCode: 409, error: code, message: "Conflict in English" },
          { status: 409 },
        ),
      );
      const { invalidate } = renderAction();
      const dialog = await openDialog();

      await userEvent.click(
        reason(dialog, d.parcelRefusalReasonLabels.NOT_PICKED_UP),
      );
      await userEvent.click(submit(dialog));

      await waitFor(() => expect(toastError).toHaveBeenCalledWith(text));
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(invalidatedKeys(invalidate)).toEqual(
        expect.arrayContaining([
          `/api/admin/orders/${ORDER_ID}`,
          `/api/admin/orders/${ORDER_ID}/history`,
          `/api/admin/orders/${ORDER_ID}/allowed-transitions`,
        ]),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    },
  );

  it("403 → names the missing right, not a conflict", async () => {
    stubRefusal(() =>
      HttpResponse.json(
        { statusCode: 403, error: "Forbidden", message: "Forbidden" },
        { status: 403 },
      ),
    );
    renderAction();
    const dialog = await openDialog();

    await userEvent.click(
      reason(dialog, d.parcelRefusalReasonLabels.NOT_PICKED_UP),
    );
    await userEvent.click(submit(dialog));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(dict.orderStatus.forbidden),
    );
  });

  it("any other failure → the generic copy, never the server's English, and the draft stays", async () => {
    stubRefusal(() =>
      HttpResponse.json(
        { statusCode: 500, error: "Internal", message: "boom" },
        { status: 500 },
      ),
    );
    renderAction();
    const dialog = await openDialog();

    await userEvent.click(
      reason(dialog, d.parcelRefusalReasonLabels.NOT_PICKED_UP),
    );
    await userEvent.type(note(dialog), "180 ₴");
    await userEvent.click(submit(dialog));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.parcelRefusalFailed),
    );
    // Nothing was written — the operator can try again with the same draft.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(note(screen.getByRole("dialog"))).toHaveValue("180 ₴");
  });
});
