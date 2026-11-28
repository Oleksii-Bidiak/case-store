import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import type { ReturnEntity } from "@/entities/return";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { ReduceCreditAction } from "./reduce-credit-action";

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// The unsaved-changes guard (TASK-2538) navigates through the App Router.
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  usePathname: () => "/returns/return-uuid-1",
}));

/**
 * «Зменшити» against a version of the return that moved (TASK-2537): the
 * dialog sends the `updatedAt` it was opened on, and a 409 STALE_WRITE opens
 * the stale-write panel inside the dialog instead of a banner or a toast.
 */

const r = dict.returnMoney;
const m = dict.orderMoney;
const c = dict.canon;
const RETURN_ID = "return-uuid-1";
const OPENED_AT = "2026-10-20T10:00:00.000Z";
const FRESH_AT = "2026-10-21T10:00:00.000Z";

const rma = { id: RETURN_ID, orderId: "order-uuid-1", updatedAt: OPENED_AT };

function makeReturn(overrides: Partial<ReturnEntity> = {}): ReturnEntity {
  return {
    id: RETURN_ID,
    orderId: "order-uuid-1",
    status: "RECEIVED",
    reason: null,
    requestedAt: OPENED_AT,
    updatedAt: OPENED_AT,
    resolvedAt: null,
    restockedAt: null,
    refundedAmount: null,
    paidOutKop: 10000,
    creditKop: 79900,
    creditReason: null,
    requestedOutcome: "REFUND",
    channel: "ACCOUNT",
    decision: "REFUND",
    decisionReason: null,
    decidedAt: OPENED_AT,
    decisionLegacy: false,
    items: [],
    ...overrides,
  };
}

const staleWrite = () =>
  HttpResponse.json(
    { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
    { status: 409 },
  );

/** The reduce PATCH: stale on the first call while `staleFirst`. */
function stubReduce({ staleFirst = true } = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  server.use(
    http.patch("*/api/admin/returns/:returnId/credit", async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      if (staleFirst && bodies.length === 1) return staleWrite();
      return HttpResponse.json({
        data: makeReturn({ creditKop: 50000, updatedAt: "2026-10-22T00:00Z" }),
      });
    }),
  );
  return bodies;
}

/** A colleague lowered the credit to 600.00 in another tab. */
function serveFresh() {
  const reads: string[] = [];
  server.use(
    http.get("*/api/admin/returns/:returnId", ({ params }) => {
      reads.push(String(params.returnId));
      return HttpResponse.json({
        data: makeReturn({ creditKop: 60000, updatedAt: FRESH_AT }),
      });
    }),
  );
  return reads;
}

const WRITER = { permissions: ["returns:read", "returns:write"] };

function renderAction() {
  return renderWithProviders(
    <UnsavedChangesProvider>
      <ReduceCreditAction rma={rma} creditKop={79900} paidOutKop={10000} />
    </UnsavedChangesProvider>,
    { auth: WRITER },
  );
}

async function openAndFill(amountText: string, reasonText: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: r.reduceActionAria }));
  const dialog = await screen.findByRole("dialog", { name: r.reduceTitle });
  const amount = within(dialog).getByLabelText(r.reduceAmountLabel);
  const reason = within(dialog).getByRole("textbox", {
    name: r.reduceReasonLabel,
  });
  await user.clear(amount);
  await user.type(amount, amountText);
  await user.type(reason, reasonText);
  const submit = () =>
    user.click(within(dialog).getByRole("button", { name: /^Зменшити/ }));
  return { user, dialog, amount, reason, submit };
}

beforeEach(() => {
  jest.mocked(toast.success).mockClear();
  jest.mocked(toast.error).mockClear();
});

describe("ReduceCreditAction — a reduce refused as stale (TASK-2537)", () => {
  it("sends the version it was opened on and shows the panel on 409", async () => {
    const bodies = stubReduce();
    renderAction();

    const { dialog, amount, reason, submit } = await openAndFill(
      "500",
      "Подряпина",
    );
    await submit();

    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(bodies[0]).toEqual({
      creditKop: 50000,
      reason: "Подряпина",
      expectedUpdatedAt: OPENED_AT,
    });
    // The draft stays where it was typed; no toast, no banner.
    expect(amount).toHaveValue("500");
    expect(reason).toHaveValue("Подряпина");
    expect(toast.error).not.toHaveBeenCalled();
    expect(
      within(dialog).getByRole("button", { name: /^Зменшити/ }),
    ).toBeDisabled();
  });

  it("«Перечитати» refetches the return and re-seeds the dialog", async () => {
    stubReduce();
    const reads = serveFresh();
    renderAction();

    const { user, dialog, submit } = await openAndFill("500", "Подряпина");
    await submit();
    await user.click(
      await within(dialog).findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() =>
      expect(within(dialog).queryByText(c.staleWriteTitle)).toBeNull(),
    );
    expect(reads).toContain(RETURN_ID);
    expect(within(dialog).getByLabelText(r.reduceAmountLabel)).toHaveValue(
      "600",
    );
    expect(
      within(dialog).getByRole("textbox", { name: r.reduceReasonLabel }),
    ).toHaveValue("");
  });

  it("«Залишити мої зміни» keeps the draft and the next save sends the fresh token", async () => {
    const bodies = stubReduce();
    serveFresh();
    renderAction();

    const { user, dialog, amount, reason, submit } = await openAndFill(
      "500",
      "Подряпина",
    );
    await submit();
    await user.click(
      await within(dialog).findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(within(dialog).queryByText(c.staleWriteTitle)).toBeNull(),
    );
    expect(amount).toHaveValue("500");
    expect(reason).toHaveValue("Подряпина");

    await submit();
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      creditKop: 50000,
      reason: "Подряпина",
      expectedUpdatedAt: FRESH_AT,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(r.reduceToast),
    );
  });
});

describe("ReduceCreditAction — closing with a draft (TASK-2538)", () => {
  it("asks before «Скасувати» drops a typed reason", async () => {
    renderAction();
    const { user, dialog } = await openAndFill("500", "Подряпина");

    await user.click(within(dialog).getByRole("button", { name: m.cancel }));

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    // «Залишитися» keeps the dialog and the draft.
    await user.click(screen.getByRole("button", { name: c.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).toBeNull(),
    );
    expect(screen.getByText(r.reduceTitle)).toBeInTheDocument();
  });

  it("closes a clean dialog without asking", async () => {
    const user = userEvent.setup();
    renderAction();
    await user.click(screen.getByRole("button", { name: r.reduceActionAria }));
    const dialog = await screen.findByRole("dialog", { name: r.reduceTitle });

    await user.click(within(dialog).getByRole("button", { name: m.cancel }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: r.reduceTitle })).toBeNull(),
    );
    expect(screen.queryByText(c.unsavedLeaveTitle)).toBeNull();
  });
});
