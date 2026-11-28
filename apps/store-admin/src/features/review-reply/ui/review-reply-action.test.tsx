import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  waitFor,
  userEvent,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { PERM } from "@/entities/permission";
import type { AdminReviewEntity } from "@/entities/review";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { toast } from "@/shared/ui/toast";
import { ReviewReplyAction, ReviewReplyDialog } from "./review-reply-action";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/reviews",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

beforeEach(() => (toast.error as jest.Mock).mockClear());

const d = dict.reviews;

/** A reply version as the API spells it: 64 hex characters (TASK-2537). */
const version = (digit: string) => digit.repeat(64);

function makeReview(overrides: Partial<AdminReviewEntity> = {}) {
  return {
    id: "review-uuid-1",
    userId: "user-uuid-1",
    productId: "product-uuid-1",
    rating: 2,
    comment: "Прийшов подряпаний.",
    verifiedPurchase: true,
    textStatus: "APPROVED",
    ratingVisible: true,
    reply: null,
    replyVersion: version("0"),
    createdAt: "2026-06-01T10:00:00.000Z",
    userEmail: "olena@example.com",
    productName: "iPhone 15 Pro Case",
    productSku: "CASE-IP15P-BLK",
    ...overrides,
  } as AdminReviewEntity;
}

function renderAction(
  review: AdminReviewEntity,
  permissions: string[] = [PERM.reviewsWrite],
) {
  return renderWithProviders(
    <WithAuth isOwner={false} permissions={permissions}>
      <ReviewReplyAction review={review} />
    </WithAuth>,
  );
}

/**
 * TASK-446 — the shop answering a review in public.
 *
 * Gated on `reviews:write`, which is deliberately NOT `reviews:moderate`:
 * deciding what stays on the site and speaking as the shop to every visitor are
 * different jobs, and the backend guards them separately.
 */
describe("ReviewReplyAction (TASK-446)", () => {
  it("renders nothing at all without reviews:write", () => {
    const { container } = renderAction(makeReview(), [PERM.reviewsModerate]);

    // Not a disabled button, not a tooltip — nothing. A control whose only
    // possible outcome is a 403 is worse than an absent one.
    expect(container).toBeEmptyDOMElement();
  });

  it("posts the typed body to the reply endpoint", async () => {
    const user = userEvent.setup();
    let posted: { id: string; body: unknown } | null = null;
    server.use(
      http.post(
        "*/api/admin/reviews/:id/reply",
        async ({ params, request }) => {
          const payload = (await request.json()) as { body: string };
          posted = { id: params.id as string, body: payload.body };
          return HttpResponse.json({
            data: {
              body: payload.body,
              createdAt: "2026-06-02T10:00:00.000Z",
              version: version("1"),
            },
          });
        },
      ),
    );

    renderAction(makeReview());

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(
      await screen.findByLabelText(d.replyLabel),
      "Вибачте, надішлемо заміну.",
    );
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    await waitFor(() =>
      expect(posted).toEqual({
        id: "review-uuid-1",
        body: "Вибачте, надішлемо заміну.",
      }),
    );
  });

  /**
   * The endpoint is an UPSERT — a second POST replaces the first. Seeding the
   * textarea with what is already published makes editing an answer an EDIT
   * instead of retyping it from memory, and the note says the replacement is
   * coming BEFORE the operator commits to it.
   */
  it("seeds the textarea from the existing reply and warns that saving replaces it", async () => {
    const user = userEvent.setup();
    renderAction(
      makeReview({
        reply: {
          body: "Дякуємо за відгук!",
          createdAt: "2026-06-02T10:00:00.000Z",
        },
      }),
    );

    await user.click(screen.getByRole("button", { name: d.replyEditAction }));

    expect(await screen.findByLabelText(d.replyLabel)).toHaveValue(
      "Дякуємо за відгук!",
    );
    expect(screen.getByText(d.replyReplaceNote)).toBeInTheDocument();
  });

  /**
   * forms.md Rule 2a. The review is async server data that refetches under the
   * dialog — every mutation on this screen invalidates the list. Seeding
   * `useState` from the prop, or re-keying the dialog, would throw away a reply
   * half-typed at the moment the refetch lands.
   */
  it("keeps an in-progress answer when the review refetches underneath it", async () => {
    const user = userEvent.setup();
    const review = makeReview();
    const { rerender } = renderAction(review);

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    const textarea = await screen.findByLabelText(d.replyLabel);
    await user.type(textarea, "Пишемо відповідь…");

    // The list refetched: a new object for the same review, with a reply someone
    // else published while this one was being typed.
    rerender(
      <WithAuth isOwner={false} permissions={[PERM.reviewsWrite]}>
        <ReviewReplyAction
          review={makeReview({
            reply: {
              body: "Чужа відповідь",
              createdAt: "2026-06-02T10:00:00.000Z",
            },
          })}
        />
      </WithAuth>,
    );

    expect(screen.getByLabelText(d.replyLabel)).toHaveValue(
      "Пишемо відповідь…",
    );
  });

  /**
   * TASK-598 — the other half of Rule 2a, and the dangerous half.
   *
   * `keepDirtyValues` holds a dirty field against every later `values`, and
   * closing the dialog unmounts the textarea without clearing that flag. So an
   * abandoned draft was held for the life of the row, while the button label and
   * the "saving will replace it" line went on reading the SERVER value — the UI
   * said "there is a published answer and saving replaces it" over a box showing
   * something else entirely.
   */
  it("drops an abandoned draft, so it cannot overwrite an answer published meanwhile", async () => {
    const user = userEvent.setup();
    const { rerender } = renderAction(makeReview());

    // Types an answer, thinks better of it, closes the dialog without saving.
    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(
      await screen.findByLabelText(d.replyLabel),
      "Чернетка, яку передумали",
    );
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));

    // Meanwhile a colleague answers this review; the list refetches.
    rerender(
      <WithAuth isOwner={false} permissions={[PERM.reviewsWrite]}>
        <ReviewReplyAction
          review={makeReview({
            reply: {
              body: "Чужа опублікована відповідь",
              createdAt: "2026-06-02T10:00:00.000Z",
            },
          })}
        />
      </WithAuth>,
    );

    // Reopening must show what is LIVE. Showing the old draft under a label that
    // says "edit the reply" is how a colleague's words get overwritten unseen.
    await user.click(screen.getByRole("button", { name: d.replyEditAction }));

    expect(await screen.findByLabelText(d.replyLabel)).toHaveValue(
      "Чужа опублікована відповідь",
    );
  });

  it("refuses to submit an empty answer", async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post("*/api/admin/reviews/:id/reply", () => {
        posted = true;
        return HttpResponse.json({
          data: {
            body: "",
            createdAt: "2026-06-02T10:00:00.000Z",
            version: version("1"),
          },
        });
      }),
    );

    renderAction(makeReview());

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await screen.findByLabelText(d.replyLabel);
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    // The DTO's `@IsNotEmpty` would reject it anyway; the point is not to
    // spend a round trip discovering that, and not to publish an empty answer
    // — and, since TASK-1984, to say so under the field.
    expect(await screen.findByText(d.replyRequired)).toBeInTheDocument();
    expect(screen.getByLabelText(d.replyLabel)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(posted).toBe(false);
  });

  it("refuses an answer of spaces with the same words", async () => {
    const user = userEvent.setup();
    renderAction(makeReview());

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(await screen.findByLabelText(d.replyLabel), "   ");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    expect(await screen.findByText(d.replyRequired)).toBeInTheDocument();
  });

  // TASK-1984 Rule 6b: a server 400 on `body` is said under the field.
  it("puts a refused body under the field, not in a toast", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/admin/reviews/:id/reply", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: "body must be shorter than or equal to 1000 characters",
            fieldErrors: [{ field: "body", constraint: "maxLength" }],
          },
          { status: 400 },
        ),
      ),
    );
    renderAction(makeReview());

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(await screen.findByLabelText(d.replyLabel), "Дякуємо!");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    expect(await screen.findByText(dict.forms.tooLong)).toBeInTheDocument();
  });
});

/**
 * Wave 198 (TASK-1057, ReviewsProposal В8): the dialog opens from the row's
 * «⋯» menu, quotes the review it answers (stars, text, author, purchase mark)
 * and counts the answer against the API's 1000-character limit as it is typed.
 */
describe("ReviewReplyDialog (wave 198)", () => {
  function renderDialog(
    review: AdminReviewEntity,
    onOpenChange: (open: boolean) => void = jest.fn(),
  ) {
    return renderWithProviders(
      <WithAuth isOwner={false} permissions={[PERM.reviewsWrite]}>
        <ReviewReplyDialog review={review} open onOpenChange={onOpenChange} />
      </WithAuth>,
    );
  }

  it("quotes the review with its stars, author and purchase mark", async () => {
    renderDialog(makeReview());

    const quote = await screen.findByRole("figure", {
      name: d.replyReviewLabel,
    });
    expect(quote).toHaveTextContent("Прийшов подряпаний.");
    expect(quote).toHaveTextContent(`olena@example.com · ${d.bought}`);
    expect(
      screen.getByRole("img", { name: d.ratingAria(2) }),
    ).toBeInTheDocument();
  });

  it("counts the answer against the 1000-character limit as it is typed", async () => {
    const user = userEvent.setup();
    renderDialog(makeReview());

    expect(await screen.findByText(d.replyCounter(0, 1000))).toBeVisible();
    await user.type(screen.getByLabelText(d.replyLabel), "Дякуємо");
    expect(screen.getByText(d.replyCounter(7, 1000))).toBeVisible();
    expect(screen.getByText(d.replyHint)).toBeVisible();
    // The counter is read out with the field, not as a stray number.
    expect(screen.getByLabelText(d.replyLabel)).toHaveAccessibleDescription(
      expect.stringContaining(d.replyCounter(7, 1000)),
    );
  });

  it("closes through onOpenChange after a successful publish", async () => {
    const user = userEvent.setup();
    const onOpenChange = jest.fn();
    server.use(
      http.post("*/api/admin/reviews/:id/reply", async ({ request }) => {
        const payload = (await request.json()) as { body: string };
        return HttpResponse.json({
          data: {
            body: payload.body,
            createdAt: "2026-06-02T10:00:00.000Z",
            version: version("1"),
          },
        });
      }),
    );
    renderDialog(makeReview(), onOpenChange);

    await user.type(await screen.findByLabelText(d.replyLabel), "Дякуємо!");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("renders nothing without reviews:write, even when asked to open", () => {
    renderWithProviders(
      <WithAuth isOwner={false} permissions={[PERM.reviewsModerate]}>
        <ReviewReplyDialog
          review={makeReview()}
          open
          onOpenChange={jest.fn()}
        />
      </WithAuth>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("ReviewReplyDialog — a colleague answered first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const LOADED = makeReview();
  const THEIRS = "Відповідь колеги";

  /**
   * The row stays the one the dialog opened with; the server moved on. The
   * moderation list (the only admin read of a review) serves `served.current`;
   * a reply with an old version is a 409.
   */
  function enforcingServer() {
    const served = { current: LOADED };
    const posts: Array<{ body: string; expectedReplyVersion?: string }> = [];
    let n = 0;
    server.use(
      http.get("*/api/admin/reviews", () =>
        HttpResponse.json({
          data: [served.current],
          meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
        }),
      ),
      http.post("*/api/admin/reviews/:id/reply", async ({ request }) => {
        const body = (await request.json()) as {
          body: string;
          expectedReplyVersion?: string;
        };
        posts.push(body);
        if (body.expectedReplyVersion !== served.current.replyVersion) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        const reply = {
          body: body.body,
          createdAt: "2026-06-03T10:00:00.000Z",
        };
        served.current = {
          ...served.current,
          reply,
          replyVersion: version(String(++n)),
        };
        return HttpResponse.json({
          data: { ...reply, version: served.current.replyVersion },
        });
      }),
    );
    return {
      posts,
      served,
      colleague: () => {
        served.current = {
          ...LOADED,
          reply: { body: THEIRS, createdAt: "2026-06-02T10:00:00.000Z" },
          replyVersion: version("c"),
        };
      },
    };
  }

  function renderGuarded(onOpenChange = jest.fn()) {
    renderWithProviders(
      <UnsavedChangesProvider>
        <WithAuth isOwner={false} permissions={[PERM.reviewsWrite]}>
          <ReviewReplyDialog review={LOADED} open onOpenChange={onOpenChange} />
        </WithAuth>
      </UnsavedChangesProvider>,
    );
    return onOpenChange;
  }

  const field = () => screen.getByLabelText(d.replyLabel);

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText(d.replyLabel), "Дякуємо!");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));
  }

  it("refuses to overwrite the colleague's answer: the panel, the draft kept", async () => {
    const user = userEvent.setup();
    const { posts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(posts[0]).toEqual({
      body: "Дякуємо!",
      expectedReplyVersion: LOADED.replyVersion,
    });
    expect(field()).toHaveValue("Дякуємо!");
    expect(screen.getByRole("button", { name: d.replySubmit })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("«Перечитати» shows the colleague's answer", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(field()).toHaveValue(THEIRS));
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    // Their answer is live now: saving would replace it, and the dialog says so.
    expect(screen.getByText(d.replyReplaceNote)).toBeInTheDocument();
  });

  it("«Залишити мої зміни» keeps the draft, warns, and replaces deliberately", async () => {
    const user = userEvent.setup();
    const { posts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(field()).toHaveValue("Дякуємо!");
    expect(screen.getByText(d.replyReplaceNote)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(posts[1]).toEqual({
      body: "Дякуємо!",
      expectedReplyVersion: version("c"),
    });
  });

  it("closing over a draft asks; a clean dialog closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await screen.findByLabelText(d.replyLabel);
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await user.type(field(), "Чернетка");
    await user.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("ReviewReplyAction — a correction right after a save (TASK-2537)", () => {
  it("the second answer carries the version the first one produced", async () => {
    const user = userEvent.setup();
    const posts: Array<{ expectedReplyVersion?: string }> = [];
    let current = version("0");
    let n = 0;
    server.use(
      http.post("*/api/admin/reviews/:id/reply", async ({ request }) => {
        const body = (await request.json()) as {
          body: string;
          expectedReplyVersion?: string;
        };
        posts.push(body);
        if (body.expectedReplyVersion !== current) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        current = version(String(++n));
        return HttpResponse.json({
          data: {
            body: body.body,
            createdAt: "2026-06-03T10:00:00.000Z",
            version: current,
          },
        });
      }),
    );
    // The row is never refetched here: the version must come from the save.
    renderAction(makeReview());

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(await screen.findByLabelText(d.replyLabel), "Дякуємо!");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: d.replyAction }));
    await user.type(await screen.findByLabelText(d.replyLabel), " Ще раз");
    await user.click(screen.getByRole("button", { name: d.replySubmit }));

    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].expectedReplyVersion).toBe(version("1"));
    expect(
      screen.queryByText(dict.canon.staleWriteTitle),
    ).not.toBeInTheDocument();
  });
});
