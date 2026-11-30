import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import {
  getAdminListDiscountsQueryKey,
  useAdminListDiscounts,
  type DiscountEntity,
} from "@/entities/discount";
import { useDiscountStatus } from "./use-discount-status";

const d = dict.discounts;

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const DISCOUNT: DiscountEntity = {
  id: "d-1",
  code: "SUMMER500",
  type: "FIXED",
  value: "500.00",
  minSpend: "3000.00",
  maxRedemptions: null,
  perUserLimit: null,
  redeemedCount: 12,
  startsAt: null,
  expiresAt: null,
  isActive: true,
  showOnPromoPage: true,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

function Harness({ discount }: { discount: DiscountEntity }) {
  const { requestDeactivate, activate, isPending, confirmDialog } =
    useDiscountStatus();
  return (
    <>
      <button type="button" onClick={() => requestDeactivate(discount)}>
        off
      </button>
      <button type="button" onClick={() => activate(discount)}>
        on
      </button>
      <span>{isPending ? "pending" : "idle"}</span>
      {confirmDialog}
    </>
  );
}

function stubWrites() {
  const calls: { method: string; body?: unknown; version?: string | null }[] =
    [];
  server.use(
    http.delete("*/api/admin/discounts/d-1", ({ request }) => {
      calls.push({
        method: "DELETE",
        version: new URL(request.url).searchParams.get("expectedUpdatedAt"),
      });
      // TASK-2673: the DELETE answers the full discount, like the PATCH.
      return HttpResponse.json({ data: { ...DISCOUNT, isActive: false } });
    }),
    http.patch("*/api/admin/discounts/d-1", async ({ request }) => {
      calls.push({ method: "PATCH", body: await request.json() });
      return HttpResponse.json({ data: { ...DISCOUNT, isActive: true } });
    }),
  );
  return calls;
}

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("useDiscountStatus — «Вимкнути…» (DiscountsProposal ПК6)", () => {
  it("asks first, naming the code and the consequences — the old button switched off without a word", async () => {
    const calls = stubWrites();
    renderWithProviders(<Harness discount={DISCOUNT} />);

    await userEvent.click(screen.getByRole("button", { name: "off" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(d.disableTitle("SUMMER500"));
    expect(dialog).toHaveTextContent(d.disableDescription);
    expect(calls).toHaveLength(0);
  });

  it("sends nothing when the operator cancels", async () => {
    const calls = stubWrites();
    renderWithProviders(<Harness discount={DISCOUNT} />);

    await userEvent.click(screen.getByRole("button", { name: "off" }));
    await userEvent.click(
      await screen.findByRole("button", { name: dict.common.cancel }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(calls).toHaveLength(0);
  });

  it("soft-deactivates through the same DELETE endpoint once confirmed", async () => {
    const calls = stubWrites();
    renderWithProviders(<Harness discount={DISCOUNT} />);

    await userEvent.click(screen.getByRole("button", { name: "off" }));
    await userEvent.click(
      await screen.findByRole("button", { name: d.disableConfirm }),
    );

    // TASK-2673: the row's version rides along as a query parameter.
    await waitFor(() =>
      expect(calls).toEqual([
        { method: "DELETE", version: DISCOUNT.updatedAt },
      ]),
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.toastDeactivated),
    );
  });

  it("re-reads the list and says a colleague changed the code on a stale 409 (TASK-2673)", async () => {
    server.use(
      http.delete("*/api/admin/discounts/d-1", () =>
        HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        ),
      ),
    );
    const { queryClient } = renderWithProviders(
      <Harness discount={DISCOUNT} />,
    );
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    await userEvent.click(screen.getByRole("button", { name: "off" }));
    await userEvent.click(
      await screen.findByRole("button", { name: d.disableConfirm }),
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.toastActivateStale),
    );
    expect(toastError).not.toHaveBeenCalledWith(d.toastDeactivateFailed);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: getAdminListDiscountsQueryKey(),
    });
  });

  it("says so when the server refuses", async () => {
    server.use(
      http.delete("*/api/admin/discounts/d-1", () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    renderWithProviders(<Harness discount={DISCOUNT} />);

    await userEvent.click(screen.getByRole("button", { name: "off" }));
    await userEvent.click(
      await screen.findByRole("button", { name: d.disableConfirm }),
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.toastDeactivateFailed),
    );
  });
});

/** The row as the registry holds it — read from the list cache, like the table. */
function ListHarness() {
  const list = useAdminListDiscounts();
  const { requestDeactivate, activate, confirmDialog } = useDiscountStatus();
  const row = list.data?.data.find((item) => item.id === "d-1");
  if (!row) return <span>loading</span>;
  return (
    <>
      <span>{row.isActive ? "active" : "inactive"}</span>
      <button type="button" onClick={() => requestDeactivate(row)}>
        off
      </button>
      <button type="button" onClick={() => activate(row)}>
        on
      </button>
      {confirmDialog}
    </>
  );
}

describe("useDiscountStatus — the same row twice (TASK-2673, Rule 8d)", () => {
  it("«вимкнути → увімкнути» before the refetch lands sends the version from the DELETE response", async () => {
    const V2 = "2026-07-02T00:00:00.000Z";
    // The refetch after the first toggle never lands during the test: only the
    // cache write from the DELETE response can carry the new version.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gets = 0;
    const patches: unknown[] = [];
    server.use(
      http.get("*/api/admin/discounts", async () => {
        gets += 1;
        if (gets > 1) await gate;
        return HttpResponse.json({
          data: [DISCOUNT],
          meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
        });
      }),
      http.delete("*/api/admin/discounts/d-1", () =>
        HttpResponse.json({
          data: { ...DISCOUNT, isActive: false, updatedAt: V2 },
        }),
      ),
      http.patch("*/api/admin/discounts/d-1", async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json({
          data: { ...DISCOUNT, isActive: true, updatedAt: V2 },
        });
      }),
    );
    renderWithProviders(<ListHarness />);

    await userEvent.click(await screen.findByRole("button", { name: "off" }));
    await userEvent.click(
      await screen.findByRole("button", { name: d.disableConfirm }),
    );
    // The row now reads as inactive — from the cache write, not a refetch.
    await screen.findByText("inactive");
    await userEvent.click(screen.getByRole("button", { name: "on" }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ isActive: true, expectedUpdatedAt: V2 });
    release();
  });
});

describe("useDiscountStatus — «Увімкнути»", () => {
  it("switches back on in one step, through PATCH isActive — no prompt for the safe direction", async () => {
    const calls = stubWrites();
    renderWithProviders(
      <Harness discount={{ ...DISCOUNT, isActive: false }} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "on" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // TASK-2537: the row's version rides along, so a colleague's edit is a 409.
    await waitFor(() =>
      expect(calls).toEqual([
        {
          method: "PATCH",
          body: { isActive: true, expectedUpdatedAt: DISCOUNT.updatedAt },
        },
      ]),
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.toastActivated),
    );
  });

  it("re-reads the list and says a colleague changed the code on a stale 409 (TASK-2537)", async () => {
    server.use(
      http.patch("*/api/admin/discounts/d-1", () =>
        HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        ),
      ),
    );
    const { queryClient } = renderWithProviders(
      <Harness discount={{ ...DISCOUNT, isActive: false }} />,
    );
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    await userEvent.click(screen.getByRole("button", { name: "on" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.toastActivateStale),
    );
    expect(toastError).not.toHaveBeenCalledWith(d.toastActivateFailed);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: getAdminListDiscountsQueryKey(),
    });
  });
});
