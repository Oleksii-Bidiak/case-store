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
import { PERM } from "@/entities/permission";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { BlogCategoryFormDialog } from "./blog-category-form-dialog";

const c = dict.blogCategories;
const f = dict.blogCategoryForm;

const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams("");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => "/blog/categories",
  useSearchParams: () => mockSearchParams,
}));

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const WRITER = { permissions: [PERM.blogWrite] };
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const category = {
  id: ID,
  slug: "reviews",
  name: "Огляди",
  sortOrder: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  mockReplace.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  mockSearchParams = new URLSearchParams("");
});

describe("BlogCategoryFormDialog (КБ4 — the form over the list)", () => {
  it("stays closed without ?new or ?edit", () => {
    renderWithProviders(<BlogCategoryFormDialog />, { auth: WRITER });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("?new=1 opens «Нова категорія» and creates", async () => {
    mockSearchParams = new URLSearchParams("new=1");
    const bodies: unknown[] = [];
    server.use(
      http.post("*/api/admin/blog/categories", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: category }, { status: 201 });
      }),
    );
    renderWithProviders(<BlogCategoryFormDialog />, { auth: WRITER });

    const dialog = await screen.findByRole("dialog", {
      name: c.createHeading,
    });
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: f.name }),
      "Огляди",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: c.createSubmit }),
    );

    await waitFor(() => expect(bodies).toEqual([{ name: "Огляди" }]));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(c.toastCreated),
    );
    expect(mockReplace).toHaveBeenCalledWith("/blog/categories");
  });

  it("?edit=<id> opens «Редагувати категорію» seeded from the API and saves", async () => {
    mockSearchParams = new URLSearchParams(`edit=${ID}`);
    const bodies: unknown[] = [];
    server.use(
      http.get(`*/api/admin/blog/categories/${ID}`, () =>
        HttpResponse.json({ data: category }),
      ),
      http.put(`*/api/admin/blog/categories/${ID}`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: category });
      }),
    );
    renderWithProviders(<BlogCategoryFormDialog />, { auth: WRITER });

    const dialog = await screen.findByRole("dialog", { name: c.editHeading });
    await waitFor(() =>
      expect(within(dialog).getByLabelText(f.slug)).toHaveValue("reviews"),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: f.submit }),
    );

    await waitFor(() =>
      expect(bodies).toEqual([
        {
          name: "Огляди",
          slug: "reviews",
          expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]),
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(c.toastUpdated),
    );
  });

  // TASK-1984 Rule 6b: a taken slug is said under the slug, not in a toast.
  it("puts BLOG_CATEGORY_SLUG_CONFLICT under the slug field", async () => {
    mockSearchParams = new URLSearchParams("new=1");
    server.use(
      http.post("*/api/admin/blog/categories", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            error: "BLOG_CATEGORY_SLUG_CONFLICT",
            message: "Slug is already taken",
          },
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(<BlogCategoryFormDialog />, { auth: WRITER });

    const dialog = await screen.findByRole("dialog", {
      name: c.createHeading,
    });
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: f.name }),
      "Огляди",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: c.createSubmit }),
    );

    expect(
      await within(dialog).findByText(f.errors.slugTaken),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText(f.slug)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("«Скасувати» closes it by dropping the param", async () => {
    mockSearchParams = new URLSearchParams("new=1");
    renderWithProviders(<BlogCategoryFormDialog />, { auth: WRITER });

    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    );

    expect(mockReplace).toHaveBeenCalledWith("/blog/categories");
  });

  it("does not open for a session without blog:write", () => {
    mockSearchParams = new URLSearchParams("new=1");
    renderWithProviders(<BlogCategoryFormDialog />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("BlogCategoryFormDialog — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const k = dict.canon;
  const FRESH_AT = "2026-01-02T12:00:00.000Z";

  /** GET serves `served.current`; a PUT with an old token is a 409. */
  function enforcingServer() {
    const served = { current: category };
    const puts: Record<string, unknown>[] = [];
    server.use(
      http.get(`*/api/admin/blog/categories/${ID}`, () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.put(`*/api/admin/blog/categories/${ID}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        puts.push(body);
        if (body.expectedUpdatedAt !== served.current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        return HttpResponse.json({ data: served.current });
      }),
    );
    return {
      puts,
      // The colleague renamed the filter address in another tab.
      colleague: () => {
        served.current = { ...category, slug: "news", updatedAt: FRESH_AT };
      },
    };
  }

  function renderGuarded() {
    mockSearchParams = new URLSearchParams(`edit=${ID}`);
    renderWithProviders(
      <UnsavedChangesProvider>
        <BlogCategoryFormDialog />
      </UnsavedChangesProvider>,
      { auth: WRITER },
    );
  }

  const nameField = () => screen.getByRole("textbox", { name: f.name });
  const slugField = () => screen.getByLabelText(f.slug);

  async function typeAndSave(
    user: ReturnType<typeof userEvent.setup>,
    colleague: () => void,
  ) {
    await waitFor(() => expect(slugField()).toHaveValue("reviews"));
    colleague();
    await user.type(nameField(), " техніки");
    await user.click(screen.getByRole("button", { name: f.submit }));
  }

  it("shows the panel in the dialog and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    renderGuarded();
    await typeAndSave(user, colleague);

    expect(await screen.findByText(k.staleWriteTitle)).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: category.updatedAt });
    expect(nameField()).toHaveValue("Огляди техніки");
    expect(screen.getByRole("button", { name: f.submit })).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
    await typeAndSave(user, colleague);
    await user.click(
      await screen.findByRole("button", { name: k.staleWriteReload }),
    );

    await waitFor(() => expect(nameField()).toHaveValue("Огляди"));
    expect(slugField()).toHaveValue("news");
    expect(screen.queryByText(k.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched slug", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    renderGuarded();
    await typeAndSave(user, colleague);
    await user.click(
      await screen.findByRole("button", { name: k.staleWriteKeepMine }),
    );
    await waitFor(() => expect(slugField()).toHaveValue("news"));
    expect(nameField()).toHaveValue("Огляди техніки");

    await user.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(c.toastUpdated),
    );
    expect(puts[1]).toEqual({
      name: "Огляди техніки",
      slug: "news",
      expectedUpdatedAt: FRESH_AT,
    });
  });

  it("closing with an unsaved edit asks first", async () => {
    const user = userEvent.setup();
    enforcingServer();
    renderGuarded();

    await waitFor(() => expect(slugField()).toHaveValue("reviews"));
    await user.type(nameField(), " техніки");
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(await screen.findByText(k.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: k.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(mockReplace).toHaveBeenCalled());
  });

  it("a clean dialog closes without asking", async () => {
    const user = userEvent.setup();
    enforcingServer();
    renderGuarded();

    await waitFor(() => expect(slugField()).toHaveValue("reviews"));
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(mockReplace).toHaveBeenCalled();
    expect(screen.queryByText(k.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});
