/**
 * A colleague saved the post first (TASK-2537) and leaving with an unsaved
 * edit asks (TASK-2538). The server is token-enforcing: a PUT whose
 * `expectedUpdatedAt` is not the post's current `updatedAt` is a 409
 * `STALE_WRITE`.
 */
import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { EditBlogPostView } from "./edit-blog-post-view";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/blog/post-uuid-1/edit",
}));

jest.mock("@/shared/ui/rich-text-editor", () => ({
  __esModule: true,
  RichTextEditor: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (html: string) => void;
  }) => (
    <textarea
      data-testid="rte-stub"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const c = dict.canon;
const POST_ID = "post-uuid-1";
const OPENED_AT = "2026-06-01T09:00:00.000Z";
const FRESH_AT = "2026-06-02T12:00:00.000Z";

const POST = {
  id: POST_ID,
  slug: "iphone-16-oglyad",
  title: "Огляд iPhone 16",
  excerpt: "Короткий опис",
  content: "<p>Body</p>",
  coverImageUrl: null,
  coverBlurDataUrl: null,
  authorName: "Автор",
  author: null,
  readingMinutes: 5,
  featured: false,
  listed: true,
  categoryId: "cat-1",
  category: { id: "cat-1", slug: "guides", name: "Гайди" },
  metaTitle: null,
  metaDescription: null,
  keywords: [],
  ogImage: null,
  status: "DRAFT",
  publishedAt: null,
  scheduledAt: null,
  createdAt: OPENED_AT,
  updatedAt: OPENED_AT,
};

function enforcingServer() {
  const served = { current: POST };
  const puts: Record<string, unknown>[] = [];
  server.use(
    http.get("*/api/admin/blog/categories", () =>
      HttpResponse.json({
        data: [{ id: "cat-1", slug: "guides", name: "Гайди", sortOrder: 0 }],
      }),
    ),
    http.get(`*/api/admin/blog/posts/${POST_ID}`, () =>
      HttpResponse.json({ data: served.current }),
    ),
    http.put(`*/api/admin/blog/posts/${POST_ID}`, async ({ request }) => {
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
    // The colleague retitled the post in another tab.
    colleague: () => {
      served.current = {
        ...POST,
        title: "Огляд iPhone 16 Pro",
        updatedAt: FRESH_AT,
      };
    },
  };
}

const slugField = () => screen.getByLabelText(dict.blogPostForm.slug);
const saveButton = () =>
  screen.getByRole("button", { name: dict.common.saveChanges });

async function renderGuarded() {
  renderWithProviders(
    <UnsavedChangesProvider>
      {/* A menu link; its own preventDefault keeps jsdom from navigating
          once the guard lets a clean form go. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/orders" onClick={(event) => event.preventDefault()}>
        Замовлення
      </a>
      <EditBlogPostView postId={POST_ID} />
    </UnsavedChangesProvider>,
    { auth: { permissions: ["blog:write"] } },
  );
  await waitFor(() => expect(slugField()).toHaveValue(POST.slug));
}

async function renameAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(slugField());
  await user.type(slugField(), "iphone-16-new");
  await user.click(saveButton());
}

beforeEach(() => {
  mockPush.mockClear();
  (toast.error as jest.Mock).mockClear();
});

describe("EditBlogPostView — a colleague saved first (TASK-2537)", () => {
  it("shows the panel in the bar, keeps the edit, sends no toast and stays", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await renameAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(slugField()).toHaveValue("iphone-16-new");
    expect(saveButton()).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await renameAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(slugField()).toHaveValue(POST.slug));
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched title", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await renameAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Огляд iPhone 16 Pro" }),
      ).toBeInTheDocument(),
    );

    await user.click(saveButton());

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/blog"));
    expect(puts[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      slug: "iphone-16-new",
      title: "Огляд iPhone 16 Pro",
    });
  });
});

describe("EditBlogPostView — leaving with an unsaved edit (TASK-2538)", () => {
  it("a clean form leaves at once; a dirty one asks", async () => {
    const user = userEvent.setup();
    enforcingServer();
    await renderGuarded();

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.type(slugField(), "-x");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
  });

  it("a saved form leaves without asking", async () => {
    const user = userEvent.setup();
    enforcingServer();
    await renderGuarded();

    await renameAndSave(user);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/blog"));
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});
