/**
 * The FAQ form as a dialog over the list (FaqProposal ЧП4–ЧП8, TASK-1075 —
 * owner decision 2026-10-01: short forms open in a dialog, like blog
 * categories).
 */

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
import type { FaqItemEntity } from "@/entities/faq";
import { toast } from "@/shared/ui/toast";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { FaqFormDialog } from "./faq-form-dialog";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/faq",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const f = dict.faqForm;

const ITEM: FaqItemEntity = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  question: "Скільки коштує доставка?",
  answer: "Безкоштовно від 1 000 ₴.",
  sortOrder: 0,
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as FaqItemEntity;

function renderDialog(
  props: Partial<React.ComponentProps<typeof FaqFormDialog>> = {},
) {
  const onOpenChange = jest.fn();
  renderWithProviders(
    <FaqFormDialog open onOpenChange={onOpenChange} {...props} />,
  );
  return { onOpenChange };
}

const questionField = () => screen.getByRole("textbox", { name: f.question });
const answerField = () => screen.getByRole("textbox", { name: f.answer });

describe("FaqFormDialog — create (ЧП5)", () => {
  it("is titled «Нове запитання» and adds through «Додати запитання»", async () => {
    let body: unknown = null;
    server.use(
      http.post("*/api/admin/faq", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ data: ITEM }, { status: 201 });
      }),
    );
    const { onOpenChange } = renderDialog();

    const dialog = screen.getByRole("dialog", {
      name: dict.faq.createHeading,
    });
    await userEvent.type(questionField(), "Як оплатити?");
    await userEvent.type(answerField(), "Карткою.");
    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.faq.createSubmit }),
    );

    await waitFor(() =>
      expect(body).toEqual({
        question: "Як оплатити?",
        answer: "Карткою.",
        isActive: true,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  // TASK-1984 Rule 6b: a server 400 lands under the field it names, the dialog
  // stays open and no toast repeats it.
  it("puts a refused answer under the answer field", async () => {
    server.use(
      http.post("*/api/admin/faq", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: "Answer must be at most 5000 characters",
            fieldErrors: [{ field: "answer", constraint: "maxLength" }],
          },
          { status: 400 },
        ),
      ),
    );
    const { onOpenChange } = renderDialog();

    await userEvent.type(questionField(), "Як оплатити?");
    await userEvent.type(answerField(), "Карткою.");
    await userEvent.click(
      screen.getByRole("button", { name: dict.faq.createSubmit }),
    );

    expect(await screen.findByText(dict.forms.tooLong)).toBeInTheDocument();
    expect(answerField()).toHaveAttribute("aria-invalid", "true");
    expect(
      jest.requireMock("@/shared/ui/toast").toast.error,
    ).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("names what is missing above the form and under each field", async () => {
    renderDialog();

    await userEvent.click(
      screen.getByRole("button", { name: dict.faq.createSubmit }),
    );

    expect(await screen.findByText(f.formAlert)).toBeInTheDocument();
    expect(questionField()).toHaveAttribute("aria-invalid", "true");
    expect(answerField()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(f.errors.questionRequired)).toBeInTheDocument();
    expect(screen.getByText(f.errors.answerRequired)).toBeInTheDocument();
  });

  it("counts characters against the API's limits", async () => {
    renderDialog();

    await userEvent.type(questionField(), "Як?");
    expect(screen.getByText(f.counter(3, 500))).toBeInTheDocument();
    expect(screen.getByText(f.counter(0, 5000))).toBeInTheDocument();
  });

  it("shows the item on the site by default through a Switch", () => {
    renderDialog();

    expect(screen.getByRole("switch", { name: f.isActive })).toBeChecked();
    expect(screen.getByText(f.isActiveHint)).toBeInTheDocument();
  });
});

describe("FaqFormDialog — edit (ЧП4)", () => {
  it("prefills, previews the /info item and saves through PUT", async () => {
    let body: unknown = null;
    server.use(
      http.put(`*/api/admin/faq/${ITEM.id}`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ data: ITEM });
      }),
    );
    const { onOpenChange } = renderDialog({ item: ITEM });

    const dialog = screen.getByRole("dialog", { name: dict.faq.editHeading });
    await waitFor(() => expect(questionField()).toHaveValue(ITEM.question));

    const preview = within(dialog).getByRole("region", { name: f.preview });
    expect(within(preview).getByText(ITEM.question)).toBeInTheDocument();
    expect(within(preview).getByText(ITEM.answer)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("switch", { name: f.isActive }));
    await userEvent.click(
      within(dialog).getByRole("button", { name: f.submit }),
    );

    await waitFor(() =>
      expect(body).toEqual({
        question: ITEM.question,
        answer: ITEM.answer,
        isActive: false,
        expectedUpdatedAt: ITEM.updatedAt,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("«Скасувати» closes without saving", async () => {
    let calls = 0;
    server.use(
      http.put(`*/api/admin/faq/${ITEM.id}`, () => {
        calls += 1;
        return HttpResponse.json({ data: ITEM });
      }),
    );
    const { onOpenChange } = renderDialog({ item: ITEM });

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(calls).toBe(0);
  });

  it("is read-only without faq:write — values as text, only «Закрити» (TASK-667)", async () => {
    const { onOpenChange } = renderDialog({ item: ITEM, readOnly: true });

    const dialog = screen.getByRole("dialog", { name: dict.faqForm.question });
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(dialog).getAllByText(ITEM.question).length).toBeGreaterThan(
      0,
    );
    expect(
      within(dialog).getByText(dict.readOnlyView.notices.faq),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: f.submit }),
    ).not.toBeInTheDocument();
    const [close] = within(dialog).getAllByRole("button", {
      name: dict.common.close,
    });
    await userEvent.click(close);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("FaqFormDialog — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-01-02T12:00:00.000Z";

  beforeEach(() => (toast.error as jest.Mock).mockClear());

  /**
   * The list's row stays the one the dialog opened with (`ITEM`); the server
   * moved on. GET serves `served.current`; a PUT with an old token is a 409.
   */
  function enforcingServer() {
    const served = { current: ITEM };
    const puts: Record<string, unknown>[] = [];
    server.use(
      http.get(`*/api/admin/faq/${ITEM.id}`, () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.put(`*/api/admin/faq/${ITEM.id}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        puts.push(body);
        if (body.expectedUpdatedAt !== served.current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        served.current = {
          ...served.current,
          ...body,
          updatedAt: "2026-01-03T00:00:00.000Z",
        } as FaqItemEntity;
        return HttpResponse.json({ data: served.current });
      }),
    );
    return {
      puts,
      // The colleague hid the question in another tab.
      colleague: () => {
        served.current = { ...ITEM, isActive: false, updatedAt: FRESH_AT };
      },
    };
  }

  function renderGuarded() {
    const onOpenChange = jest.fn();
    renderWithProviders(
      <UnsavedChangesProvider>
        <FaqFormDialog open onOpenChange={onOpenChange} item={ITEM} />
      </UnsavedChangesProvider>,
    );
    return onOpenChange;
  }

  const activeSwitch = () => screen.getByRole("switch", { name: f.isActive });

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await waitFor(() => expect(questionField()).toHaveValue(ITEM.question));
    await user.type(questionField(), " Україною");
    await user.click(screen.getByRole("button", { name: f.submit }));
  }

  it("shows the panel in the dialog, keeps what was typed, and stays open", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: ITEM.updatedAt });
    expect(questionField()).toHaveValue(`${ITEM.question} Україною`);
    expect(screen.getByRole("button", { name: f.submit })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(questionField()).toHaveValue(ITEM.question));
    expect(activeSwitch()).not.toBeChecked();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched switch", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(activeSwitch()).not.toBeChecked());
    expect(questionField()).toHaveValue(`${ITEM.question} Україною`);

    await user.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(puts[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      question: `${ITEM.question} Україною`,
      isActive: false,
    });
  });

  it("closing with an unsaved edit asks first; a clean dialog closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await waitFor(() => expect(questionField()).toHaveValue(ITEM.question));
    await user.type(questionField(), " Україною");
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: c.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
