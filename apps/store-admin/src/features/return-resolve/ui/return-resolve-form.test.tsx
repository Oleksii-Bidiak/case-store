import type { ReactElement } from "react";
import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderMoneyControllerGetQueryKey,
} from "@/entities/order";
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import type { ReturnEntity } from "@/entities/return";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { ReturnResolveForm } from "./return-resolve-form";

const d = dict.returns;

// The unsaved-changes guard (TASK-2538) navigates through the App Router.
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  usePathname: () => "/returns/return-uuid-1234",
}));

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

/**
 * TASK-716: the actions exist only for a session holding `returns:write`, so
 * every behavioural test renders one. The refusal is its own describe below.
 */
const WRITER = { permissions: ["returns:read", "returns:write"] };
const renderAsWriter = (ui: ReactElement) =>
  renderWithProviders(ui, { auth: WRITER });

function makeReturn(overrides: Partial<ReturnEntity> = {}): ReturnEntity {
  return {
    id: "return-uuid-1234",
    orderId: "order-uuid-1234",
    status: "APPROVED",
    reason: "Не підійшов розмір",
    operatorNotes: null,
    requestedAt: "2026-07-01T10:00:00.000Z",
    updatedAt: "2026-07-01T10:00:00.000Z",
    resolvedAt: null,
    restockedAt: null,
    refundedAmount: null,
    requestedOutcome: "REFUND",
    channel: "ACCOUNT",
    // An approved return under a REFUND decision unless a test says otherwise.
    decision: "REFUND",
    decisionReason: null,
    decidedAt: "2026-07-02T10:00:00.000Z",
    decisionLegacy: false,
    // Two units at 499.00: the refund ceiling (TASK-785) is 998.00, so a 499.00
    // refund is the partial one the money tests below send.
    items: [
      {
        id: "return-item-1",
        orderItemId: "order-item-1",
        quantity: 2,
        productName: "Чохол iPhone 15",
        price: "499.00",
      },
    ],
    ...overrides,
  };
}

/** Stub the resolve PATCH, capturing the body the client actually sent. */
function stubResolve(respond: () => Response | Promise<Response>) {
  const bodies: Array<Record<string, unknown>> = [];
  server.use(
    http.patch("*/api/admin/returns/:returnId", async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return respond();
    }),
  );
  return bodies;
}

const nextStep = () => screen.getByRole("region", { name: d.resolveHeading });

describe("ReturnResolveForm — one «Наступний крок» per status (TASK-1056)", () => {
  /**
   * TASK-2044 — APPROVED and REJECTED come from a decision
   * (`features/return-decide`), never from this card: the PATCH answers them
   * with RETURN_USE_DECISION_ENDPOINT.
   */
  it("offers no step on a fresh request — the decision comes first", () => {
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "REQUESTED", decision: null })}
      />,
    );

    const card = within(nextStep());
    expect(card.getByText(d.nextRequested)).toBeInTheDocument();
    expect(card.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("never sends APPROVED or REJECTED from any status", async () => {
    const bodies = stubResolve(() => HttpResponse.json({ data: makeReturn() }));
    for (const status of [
      "REQUESTED",
      "APPROVED",
      "RECEIVED",
      "REJECTED",
    ] as const) {
      const { unmount } = renderAsWriter(
        <ReturnResolveForm rma={makeReturn({ status })} />,
      );
      for (const button of within(nextStep()).queryAllByRole("button")) {
        expect(button).not.toHaveTextContent(/Схвалити|Відхилити/);
      }
      unmount();
    }
    expect(bodies).toHaveLength(0);
  });

  it("offers «Товар отримано» after a decision of any kind", () => {
    for (const decision of ["REFUND", "REPLACEMENT", "REPAIR"] as const) {
      const { unmount } = renderAsWriter(
        <ReturnResolveForm rma={makeReturn({ decision })} />,
      );
      expect(
        within(nextStep()).getByRole("button", { name: d.markReceived }),
      ).toBeInTheDocument();
      unmount();
    }
  });

  it("says a repair returns no money — and offers no step", () => {
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "RECEIVED", decision: "REPAIR" })}
      />,
    );

    expect(
      within(nextStep()).getByText(d.nextReceivedNoRefund(d.decisionREPAIR)),
    ).toBeInTheDocument();
    expect(within(nextStep()).queryByRole("button")).not.toBeInTheDocument();
  });

  // TASK-2049: a received replacement points at the replacement order.
  it("points a received replacement at the replacement order", () => {
    const { unmount } = renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "RECEIVED", decision: "REPLACEMENT" })}
      />,
    );
    expect(
      within(nextStep()).getByText(d.nextReceivedReplacement(false)),
    ).toBeInTheDocument();
    unmount();

    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({
          status: "RECEIVED",
          decision: "REPLACEMENT",
          replacementOrderId: "9b1c4d7e-0000-4000-8000-000000000003",
        })}
      />,
    );
    expect(
      within(nextStep()).getByText(d.nextReceivedReplacement(true)),
    ).toBeInTheDocument();
  });

  it("points a refused request at the decision instead of offering a step", () => {
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "REJECTED", decision: "REJECT" })}
      />,
    );
    expect(screen.getByText(d.nextRejected)).toBeInTheDocument();
    expect(within(nextStep()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers no control at all once the money went back", () => {
    renderAsWriter(
      <ReturnResolveForm rma={makeReturn({ status: "REFUNDED" })} />,
    );
    expect(screen.getByText(d.resolveNoTransitions)).toBeInTheDocument();
    expect(within(nextStep()).queryByRole("button")).not.toBeInTheDocument();
  });

  it("says «Рішення збережено» after a step", async () => {
    stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ status: "RECEIVED" }) }),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.resolveSuccess),
    );
  });
});

describe("ReturnResolveForm — the restock question (TASK-340)", () => {
  it("asks it only at «Товар отримано», ticked by default (Р3)", () => {
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    const box = screen.getByRole("checkbox", { name: d.restockUnits(2) });
    expect(box).toBeChecked();
    expect(screen.getByText(d.resolveRestockHint)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: d.markReceived }),
    ).toBeInTheDocument();
  });

  it("sends restock: true when it stays ticked", async () => {
    const bodies = stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ status: "RECEIVED" }) }),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ status: "RECEIVED", restock: true });
  });

  it("omits `restock` from the body once the operator unticks it", async () => {
    const bodies = stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ status: "RECEIVED" }) }),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(
      screen.getByRole("checkbox", { name: d.restockUnits(2) }),
    );
    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty("restock");
    expect(bodies[0].status).toBe("RECEIVED");
  });

  it("refuses to offer a second restock once the goods were already credited", () => {
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ restockedAt: "2026-07-05T09:00:00.000Z" })}
      />,
    );

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.getByText(d.resolveRestockAlreadyDone)).toBeInTheDocument();
  });
});

/**
 * R2 (TASK-2046) — the money left this card. «Сума повернення» + «Гроші
 * повернуто» recorded a figure on the return that the order never saw; now
 * «До повернення» and its payouts live on the money card the page puts under
 * the step, and REFUNDED follows from the payouts (the PATCH refuses it with
 * RETURN_REFUND_DERIVED). These replace the three B1-skipped refund tests.
 */
describe("ReturnResolveForm — a received REFUND return (R2, TASK-2046)", () => {
  const received = () => makeReturn({ status: "RECEIVED" });

  it("points at the money card — no amount field and no «Гроші повернуто»", () => {
    renderAsWriter(<ReturnResolveForm rma={received()} />);

    const card = within(nextStep());
    expect(card.getByText(d.nextReceived(false))).toBeInTheDocument();
    expect(card.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: d.statusREFUNDED }),
    ).not.toBeInTheDocument();
  });

  it("draws the money card the page hands it between the step and the notes", () => {
    renderAsWriter(
      <ReturnResolveForm
        rma={received()}
        money={<section data-testid="money-slot" />}
      />,
    );

    const slot = screen.getByTestId("money-slot");
    const notes = screen.getByText(d.operatorNotes, { selector: "h3" });
    // DOCUMENT_POSITION_FOLLOWING = 4
    expect(nextStep().compareDocumentPosition(slot) & 4).toBeTruthy();
    expect(slot.compareDocumentPosition(notes) & 4).toBeTruthy();
  });

  it("draws it for a reader too, under the view-only step", () => {
    renderWithProviders(
      <ReturnResolveForm
        rma={received()}
        money={<section data-testid="money-slot" />}
      />,
      { auth: { permissions: ["returns:read"] } },
    );

    expect(screen.getByTestId("money-slot")).toBeInTheDocument();
    expect(screen.getByText(dict.common.viewOnly)).toBeInTheDocument();
  });

  it("sends «Товар отримано» with no amount in the body", async () => {
    const bodies = stubResolve(() => HttpResponse.json({ data: received() }));
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).not.toHaveProperty("refundedAmount");
    expect(bodies[0].status).toBe("RECEIVED");
  });

  it("refetches the order money journal after «Товар отримано» (TASK-2350)", async () => {
    stubResolve(() => HttpResponse.json({ data: received() }));
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    renderWithProviders(<ReturnResolveForm rma={makeReturn()} />, {
      queryClient,
      auth: WRITER,
    });

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    // The step recomputes the order (new updatedAt) — a payout built from the
    // stale journal would be refused as ORDER_STALE.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: getAdminOrderMoneyControllerGetQueryKey("order-uuid-1234"),
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: getAdminOrderControllerFindByIdQueryKey("order-uuid-1234"),
    });
  });

  it("names the derived status when a stale page is refused (RETURN_REFUND_DERIVED)", async () => {
    stubResolve(() =>
      HttpResponse.json(
        {
          error: "RETURN_REFUND_DERIVED",
          message: "A return becomes REFUNDED when its payouts cover it",
          statusCode: 400,
        },
        { status: 400 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.refusalRefundDerived),
    );
  });

  it("spins and blocks a second click while the step is saving (Р5)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bodies = stubResolve(async () => {
      await gate;
      return HttpResponse.json({ data: received() });
    });
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    const saving = await screen.findByRole("button", { name: d.saving });
    expect(saving).toBeDisabled();
    release();
    await waitFor(() => expect(bodies).toHaveLength(1));
  });
});

/**
 * TASK-956 — every 400 used to say «Повернення товару на склад доступне лише
 * для статусу…», whatever was actually wrong.
 */
describe("ReturnResolveForm — 400 texts (TASK-956)", () => {
  it("puts a DTO refusal of the notes under the notes field", async () => {
    stubResolve(() =>
      HttpResponse.json(
        {
          error: "Bad Request",
          message: [
            "operatorNotes must be shorter than or equal to 2000 characters",
          ],
          // TASK-1984: the field is read from here, not from the message.
          fieldErrors: [{ field: "operatorNotes", constraint: "maxLength" }],
          statusCode: 400,
        },
        { status: 400 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    await userEvent.type(screen.getByLabelText(d.operatorNotes), "x");
    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    expect(await screen.findByText(d.operatorNotesTooLong)).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says something true for any other 400 — not the restock sentence", async () => {
    stubResolve(() =>
      HttpResponse.json(
        { error: "Bad Request", message: "Something else", statusCode: 400 },
        { status: 400 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.resolveBadRequest),
    );
    expect(d.resolveBadRequest).not.toMatch(/склад/);
  });

  it("refetches and says so on a 409 — the server's state machine wins", async () => {
    stubResolve(() =>
      HttpResponse.json(
        { error: "Conflict", message: "moved", statusCode: 409 },
        { status: 409 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.resolveConflict),
    );
  });

  it("names a coded 409 instead of the generic «повернення змінилося» (TASK-1966)", async () => {
    stubResolve(() =>
      HttpResponse.json(
        {
          error: "RETURN_ALREADY_RESTOCKED",
          message:
            "These returned goods have already been credited back to inventory",
          statusCode: 409,
        },
        { status: 409 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.resolveRestockAlreadyDone),
    );
  });
});

describe("ReturnResolveForm — operator notes, shown once (TASK-794, TASK-1056)", () => {
  it("shows the notes once, read-only, until «Змінити»", () => {
    renderAsWriter(
      <ReturnResolveForm rma={makeReturn({ operatorNotes: "ТТН очікуємо" })} />,
    );

    expect(screen.getAllByText("ТТН очікуємо")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText(d.operatorNotesHint)).toBeInTheDocument();
  });

  it("stops typing at the DTO's limit", async () => {
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);
    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));

    expect(screen.getByLabelText(d.operatorNotes)).toHaveAttribute(
      "maxLength",
      "2000",
    );
  });

  it("sends the edited note with the next step", async () => {
    const bodies = stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ status: "RECEIVED" }) }),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    await userEvent.type(screen.getByLabelText(d.operatorNotes), "Скло ціле");
    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].operatorNotes).toBe("Скло ціле");
  });

  it("says why an over-long note blocks the step", async () => {
    const bodies = stubResolve(() => HttpResponse.json({ data: makeReturn() }));
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    // `maxLength` governs typing only; a value arriving another way still
    // meets the schema, and that refusal used to be silent.
    fireEvent.change(screen.getByLabelText(d.operatorNotes), {
      target: { value: "н".repeat(2001) },
    });
    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    expect(await screen.findByText(d.operatorNotesTooLong)).toBeInTheDocument();
    expect(screen.getByLabelText(d.operatorNotes)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(bodies).toHaveLength(0);
  });
});

/**
 * Since approve/reject moved to POST /decision (TASK-1961/2044), a REQUESTED or
 * REJECTED return has no step for the notes to ride on — they are saved on
 * their own, by a notes-only PATCH (no status), on every status.
 */
describe("ReturnResolveForm — «Зберегти примітки» on every status", () => {
  const editNotes = async (text: string) => {
    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    const field = screen.getByLabelText(d.operatorNotes);
    await userEvent.clear(field);
    if (text) await userEvent.type(field, text);
  };

  it.each([
    ["REQUESTED", null],
    ["APPROVED", "REFUND"],
    ["RECEIVED", "REPAIR"],
    ["REJECTED", "REJECT"],
    ["REFUNDED", "REFUND"],
  ] as const)(
    "saves the notes alone on a %s return — no status in the body",
    async (status, decision) => {
      const bodies = stubResolve(() =>
        HttpResponse.json({
          data: makeReturn({ status, decision, operatorNotes: "Дзвонив" }),
        }),
      );
      renderAsWriter(
        <ReturnResolveForm rma={makeReturn({ status, decision })} />,
      );

      await editNotes("  Дзвонив ");
      await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({
        operatorNotes: "Дзвонив",
        // TASK-2537: the notes are guarded like any other write.
        expectedUpdatedAt: makeReturn().updatedAt,
      });
      await waitFor(() =>
        expect(toastSuccess).toHaveBeenCalledWith(d.notesSaved),
      );
      // The editor closes once the notes are saved.
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    },
  );

  it("clears the notes with null when the field is emptied", async () => {
    const bodies = stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ status: "REJECTED" }) }),
    );
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({
          status: "REJECTED",
          decision: "REJECT",
          operatorNotes: "Стара нотатка",
        })}
      />,
    );

    await editNotes("");
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      operatorNotes: null,
      expectedUpdatedAt: makeReturn().updatedAt,
    });
  });

  it("keeps an over-long note out of the request and says why", async () => {
    const bodies = stubResolve(() => HttpResponse.json({ data: makeReturn() }));
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "REQUESTED", decision: null })}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    fireEvent.change(screen.getByLabelText(d.operatorNotes), {
      target: { value: "н".repeat(2001) },
    });
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

    expect(await screen.findByText(d.operatorNotesTooLong)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("puts the server's refusal of the notes under the field", async () => {
    stubResolve(() =>
      HttpResponse.json(
        {
          error: "Bad Request",
          message: [
            "operatorNotes must be shorter than or equal to 2000 characters",
          ],
          // TASK-1984: the field is read from here, not from the message.
          fieldErrors: [{ field: "operatorNotes", constraint: "maxLength" }],
          statusCode: 400,
        },
        { status: 400 },
      ),
    );
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "REQUESTED", decision: null })}
      />,
    );

    await editNotes("x");
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

    expect(await screen.findByText(d.operatorNotesTooLong)).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says the notes were not saved when the server fails", async () => {
    stubResolve(() => HttpResponse.json({}, { status: 500 }));
    renderAsWriter(
      <ReturnResolveForm
        rma={makeReturn({ status: "REQUESTED", decision: null })}
      />,
    );

    await editNotes("x");
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(d.notesSaveFailed),
    );
    // The text survives the failure, so a retry needs no retyping.
    expect(screen.getByLabelText(d.operatorNotes)).toHaveValue("x");
  });

  it("spins and blocks a second click while the notes are saving", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bodies = stubResolve(async () => {
      await gate;
      return HttpResponse.json({ data: makeReturn() });
    });
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await editNotes("x");
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));

    const saving = await screen.findByRole("button", { name: d.saving });
    expect(saving).toBeDisabled();
    // The step's action waits too — one PATCH at a time.
    expect(screen.getByRole("button", { name: d.markReceived })).toBeDisabled();
    release();
    await waitFor(() => expect(bodies).toHaveLength(1));
  });
});

/**
 * TASK-716 — every action here is `PATCH /admin/returns/:id`, behind
 * `returns:write`. A manager holding only `returns:read` sees the step and the
 * notes, and one line saying it is view-only.
 */
describe("ReturnResolveForm — returns:write gate (TASK-716)", () => {
  it("renders no action for a session that may only read returns", () => {
    renderWithProviders(
      <ReturnResolveForm rma={makeReturn({ operatorNotes: "Нотатка" })} />,
      { auth: { permissions: ["returns:read"] } },
    );

    expect(screen.getByText(dict.common.viewOnly)).toBeInTheDocument();
    expect(screen.getByText("Нотатка")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders neither the actions nor the view-only line while the rights are loading", () => {
    renderWithProviders(<ReturnResolveForm rma={makeReturn()} />, {
      auth: { permissions: [], arePermissionsLoading: true },
    });

    expect(screen.queryByText(dict.common.viewOnly)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders the step's actions for a session holding returns:write", () => {
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    expect(
      screen.getByRole("button", { name: d.markReceived }),
    ).toBeInTheDocument();
    expect(screen.queryByText(dict.common.viewOnly)).not.toBeInTheDocument();
  });
});

/* ── TASK-2537 / TASK-2538 / TASK-1745 ──────────────────────────────────── */

const c = dict.canon;
const FRESH_AT = "2026-07-05T09:00:00.000Z";

/** The return as a colleague left it — served by the detail GET. */
function serveFresh(fresh: ReturnEntity) {
  const reads: string[] = [];
  server.use(
    http.get("*/api/admin/returns/:returnId", ({ params }) => {
      reads.push(String(params.returnId));
      return HttpResponse.json({ data: fresh });
    }),
  );
  return reads;
}

const staleWrite = () =>
  HttpResponse.json(
    {
      statusCode: 409,
      error: "STALE_WRITE",
      message: "The record was changed by someone else",
    },
    { status: 409 },
  );

describe("ReturnResolveForm — a save refused as stale (TASK-2537)", () => {
  const rma = () =>
    makeReturn({
      status: "RECEIVED",
      decision: "REPAIR",
      operatorNotes: "Стара",
    });

  async function typeAndSave(text: string) {
    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    const field = screen.getByLabelText(d.operatorNotes);
    await userEvent.clear(field);
    await userEvent.type(field, text);
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));
  }

  it("shows the panel instead of a toast and keeps the typed note", async () => {
    const bodies = stubResolve(staleWrite);
    renderAsWriter(<ReturnResolveForm rma={rma()} />);

    await typeAndSave("Моя");

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(bodies[0]).toMatchObject({
      expectedUpdatedAt: makeReturn().updatedAt,
    });
    expect(screen.getByLabelText(d.operatorNotes)).toHaveValue("Моя");
    expect(toastError).not.toHaveBeenCalled();
    // Undecided, «Зберегти» cannot overwrite the colleague by accident.
    expect(screen.getByRole("button", { name: d.notesSave })).toBeDisabled();
  });

  it("«Перечитати» refetches and resets the note to the colleague's", async () => {
    stubResolve(staleWrite);
    const reads = serveFresh(
      makeReturn({ ...rma(), operatorNotes: "Колега", updatedAt: FRESH_AT }),
    );
    renderAsWriter(<ReturnResolveForm rma={rma()} />);

    await typeAndSave("Моя");
    await userEvent.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(reads).toEqual([makeReturn().id]);
    // The draft is gone and the editor closed. The page would re-render from
    // the refetched cache; here the prop stays, so the field proves the reset.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    expect(screen.getByLabelText(d.operatorNotes)).toHaveValue("Колега");
  });

  it("«Залишити мої зміни» keeps the draft; the next save sends the fresh token", async () => {
    let calls = 0;
    const bodies = stubResolve(() => {
      calls += 1;
      return calls === 1
        ? staleWrite()
        : HttpResponse.json({
            data: makeReturn({
              ...rma(),
              operatorNotes: "Моя",
              updatedAt: "2026-07-06T09:00:00.000Z",
            }),
          });
    });
    serveFresh(
      makeReturn({ ...rma(), operatorNotes: "Колега", updatedAt: FRESH_AT }),
    );
    renderAsWriter(<ReturnResolveForm rma={rma()} />);

    await typeAndSave("Моя");
    await userEvent.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText(d.operatorNotes)).toHaveValue("Моя");

    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      operatorNotes: "Моя",
      expectedUpdatedAt: FRESH_AT,
    });
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.notesSaved),
    );
  });

  it("keeps a transition refusal as a toast — not the panel", async () => {
    stubResolve(() =>
      HttpResponse.json(
        {
          statusCode: 409,
          error: "RETURN_TRANSITION_INVALID",
          message: "Invalid transition",
        },
        { status: 409 },
      ),
    );
    renderAsWriter(<ReturnResolveForm rma={makeReturn()} />);

    await userEvent.click(screen.getByRole("button", { name: d.markReceived }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });
});

describe("ReturnResolveForm — notes «Скасувати» (TASK-1745)", () => {
  it("restores the saved note and leaves edit mode without a request", async () => {
    const bodies = stubResolve(() => HttpResponse.json({ data: makeReturn() }));
    renderAsWriter(
      <ReturnResolveForm rma={makeReturn({ operatorNotes: "Збережена" })} />,
    );

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    const field = screen.getByLabelText(d.operatorNotes);
    await userEvent.clear(field);
    await userEvent.type(field, "Недописана");
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("Збережена")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    expect(screen.getByLabelText(d.operatorNotes)).toHaveValue("Збережена");
    expect(bodies).toHaveLength(0);
  });
});

describe("ReturnResolveForm — leaving with an unsaved note (TASK-2538)", () => {
  function renderGuarded(rma: ReturnEntity, onMenuClick: jest.Mock) {
    return renderAsWriter(
      <UnsavedChangesProvider>
        <nav>
          {/* A plain anchor stands in for the menu's next/link: the guard
              reads the DOM click, not the component. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/orders" onClick={onMenuClick}>
            Замовлення
          </a>
        </nav>
        <ReturnResolveForm rma={rma} />
      </UnsavedChangesProvider>,
    );
  }
  // A click React sees is a click the guard let through; preventDefault keeps
  // jsdom from attempting the navigation.
  const menuProbe = () =>
    jest.fn((event: { preventDefault: () => void }) => event.preventDefault());

  it("asks on a menu link while a note is half-written", async () => {
    const onMenuClick = menuProbe();
    renderGuarded(makeReturn(), onMenuClick);

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    await userEvent.type(screen.getByLabelText(d.operatorNotes), "Недописана");
    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onMenuClick).not.toHaveBeenCalled();
  });

  it("lets the menu through with a clean form and after a successful save", async () => {
    stubResolve(() =>
      HttpResponse.json({ data: makeReturn({ operatorNotes: "Готово" }) }),
    );
    const onMenuClick = menuProbe();
    renderGuarded(makeReturn(), onMenuClick);

    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(onMenuClick).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: d.notesEdit }));
    await userEvent.type(screen.getByLabelText(d.operatorNotes), "Готово");
    await userEvent.click(screen.getByRole("button", { name: d.notesSave }));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(d.notesSaved),
    );

    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(onMenuClick).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});
