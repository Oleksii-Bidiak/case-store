import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { PERM } from "@/entities/permission";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { EditDiscountView } from "./edit-discount-view";

const f = dict.discountForm;
const d = dict.discounts;
const c = dict.canon;

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/discounts/5b0c1f3e-2a4d-4c6b-9e8f-0a1b2c3d4e5f",
}));

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const WRITER = { permissions: [PERM.discountsWrite] };

const DISCOUNT_ID = "5b0c1f3e-2a4d-4c6b-9e8f-0a1b2c3d4e5f";

function makeDiscount(overrides: Record<string, unknown> = {}) {
  return {
    id: DISCOUNT_ID,
    code: "AUTUMN",
    type: "PERCENT",
    value: "10",
    minSpend: null,
    maxRedemptions: null,
    perUserLimit: null,
    redeemedCount: 12,
    // Saved by the fixed form for «1 вересня – 25 жовтня»: 00:00 Kyiv on the
    // 1st is still 31 August in UTC, and the end of 25 October (a DST day) is
    // 21:59:59.999 UTC.
    startsAt: "2026-08-31T21:00:00.000Z",
    expiresAt: "2026-10-25T21:59:59.999Z",
    isActive: true,
    showOnPromoPage: false,
    createdAt: "2026-08-01T09:00:00.000Z",
    updatedAt: "2026-08-01T09:00:00.000Z",
    ...overrides,
  };
}

function stubDiscount(discount = makeDiscount()) {
  const patchCalls: Record<string, unknown>[] = [];
  server.use(
    http.get(`*/api/admin/discounts/${DISCOUNT_ID}`, () =>
      HttpResponse.json({ data: discount }),
    ),
    http.patch(`*/api/admin/discounts/${DISCOUNT_ID}`, async ({ request }) => {
      patchCalls.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ data: discount });
    }),
  );
  return patchCalls;
}

const startsInput = () => screen.getByLabelText(f.startsAt);
const expiresInput = () => screen.getByLabelText(f.expiresAt);

beforeEach(() => {
  toastSuccess.mockReset();
  toastError.mockReset();
  mockPush.mockReset();
});

describe("EditDiscountView — dates are Kyiv calendar days (TASK-795)", () => {
  it("seeds the date inputs with the Kyiv day, not the UTC one", async () => {
    stubDiscount();
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });

    // `iso.slice(0, 10)` showed 2026-08-31 here.
    await waitFor(() => expect(startsInput()).toHaveValue("2026-09-01"));
    expect(expiresInput()).toHaveValue("2026-10-25");
  });

  it("re-saves an untouched window without moving either end", async () => {
    const patchCalls = stubDiscount();
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });
    await waitFor(() => expect(startsInput()).toHaveValue("2026-09-01"));

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );

    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect(patchCalls[0]).toMatchObject({
      startsAt: "2026-08-31T21:00:00.000Z",
      expiresAt: "2026-10-25T21:59:59.999Z",
      // TASK-2537: a clean form sends the version it shows.
      expectedUpdatedAt: "2026-08-01T09:00:00.000Z",
    });
  });
});

describe("EditDiscountView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const OPENED_AT = "2026-08-01T09:00:00.000Z";
  const FRESH_AT = "2026-08-02T12:00:00.000Z";
  /** The colleague raised the minimum to 500 and the discount to 20 %. */
  const colleagues = makeDiscount({
    value: "20",
    minSpend: "500.00",
    updatedAt: FRESH_AT,
  });

  /** GET serves `served.current`; the first PATCH is refused as stale. */
  function stubStale() {
    const served = { current: makeDiscount() };
    const patchCalls: Record<string, unknown>[] = [];
    server.use(
      http.get(`*/api/admin/discounts/${DISCOUNT_ID}`, () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.patch(
        `*/api/admin/discounts/${DISCOUNT_ID}`,
        async ({ request }) => {
          patchCalls.push((await request.json()) as Record<string, unknown>);
          if (patchCalls.length === 1) {
            served.current = colleagues;
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          return HttpResponse.json({ data: served.current });
        },
      ),
    );
    return { served, patchCalls };
  }

  function renderGuarded() {
    return renderWithProviders(
      <UnsavedChangesProvider>
        {/* A menu link; its own preventDefault keeps jsdom from navigating
            once the guard lets a clean form go. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/orders" onClick={(event) => event.preventDefault()}>
          Замовлення
        </a>
        <EditDiscountView discountId={DISCOUNT_ID} />
      </UnsavedChangesProvider>,
      { auth: WRITER },
    );
  }

  const valueInput = () => screen.getByRole("spinbutton", { name: f.value });
  const minSpendInput = () =>
    screen.getByRole("spinbutton", { name: f.minSpend });

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await waitFor(() => expect(valueInput()).toHaveValue(10));
    await user.clear(valueInput());
    await user.type(valueInput(), "15");
    await user.click(screen.getByRole("button", { name: dict.common.save }));
  }

  it("shows the panel instead of a toast and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { patchCalls } = stubStale();
    renderGuarded();

    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(patchCalls[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(valueInput()).toHaveValue(15);
    expect(toastError).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: dict.common.save }),
    ).toBeDisabled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    stubStale();
    renderGuarded();
    await typeAndSave(user);

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(valueInput()).toHaveValue(20));
    expect(minSpendInput()).toHaveValue(500);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched fields", async () => {
    const user = userEvent.setup();
    const { patchCalls } = stubStale();
    renderGuarded();
    await typeAndSave(user);

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(valueInput()).toHaveValue(15);
    await waitFor(() => expect(minSpendInput()).toHaveValue(500));

    await user.click(screen.getByRole("button", { name: dict.common.save }));

    await waitFor(() => expect(patchCalls).toHaveLength(2));
    expect(patchCalls[1]).toMatchObject({ expectedUpdatedAt: FRESH_AT });
    expect(Number(patchCalls[1].value)).toBe(15);
    expect(Number(patchCalls[1].minSpend)).toBe(500);
  });

  it("asks before a menu link drops a draft, and lets a clean form go", async () => {
    const user = userEvent.setup();
    stubDiscount();
    renderGuarded();
    await waitFor(() => expect(valueInput()).toHaveValue(10));

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.clear(valueInput());
    await user.type(valueInput(), "15");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("EditDiscountView — failed save (TASK-796)", () => {
  it("shows the API's own message instead of the generic one", async () => {
    stubDiscount();
    server.use(
      http.patch(`*/api/admin/discounts/${DISCOUNT_ID}`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: ["perUserLimit must be at least 1"],
          },
          { status: 400 },
        ),
      ),
    );
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });
    await waitFor(() => expect(startsInput()).toHaveValue("2026-09-01"));

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "perUserLimit must be at least 1",
      ),
    );
  });
});

describe("EditDiscountView — ПК3 header and stats", () => {
  it("titles the page with the code and its date-aware status", async () => {
    stubDiscount(makeDiscount({ code: "SUMMER500", expiresAt: null }));
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });

    expect(
      await screen.findByRole("heading", { level: 2, name: "SUMMER500" }),
    ).toBeInTheDocument();
    expect(screen.getByText(d.statusLive)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: d.back })).toHaveAttribute(
      "href",
      "/discounts",
    );
  });

  it("shows how many times the code was used — the one usage figure the API returns", async () => {
    stubDiscount();
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });

    expect(await screen.findByText(d.statsUsed)).toBeInTheDocument();
    expect(screen.getByText(d.statsTimes(12))).toBeInTheDocument();
  });

  it("view-only without discounts:write (ПК7, TASK-667): values as text, no save", async () => {
    stubDiscount();
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: { permissions: [PERM.discountsRead] },
    });

    expect(
      await screen.findByText(dict.readOnlyView.notices.discounts),
    ).toBeInTheDocument();
    expect(screen.getByText("01.09.2026")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText(d.statsUsed)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.common.save }),
    ).not.toBeInTheDocument();
  });

  it("says a load failure apart from the form", async () => {
    server.use(
      http.get(`*/api/admin/discounts/${DISCOUNT_ID}`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    renderWithProviders(<EditDiscountView discountId={DISCOUNT_ID} />, {
      auth: WRITER,
    });

    expect(await screen.findByText(d.loadOneError)).toBeInTheDocument();
  });
});
