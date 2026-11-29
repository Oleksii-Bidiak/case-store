/**
 * A colleague saved the banner first (TASK-2537) and leaving with an unsaved
 * edit asks (TASK-2538). The server is token-enforcing: a PUT whose
 * `expectedUpdatedAt` is not the banner's current `updatedAt` is a 409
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
import { PERM } from "@/entities/permission";
import { toast } from "@/shared/ui/toast";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { EditBannerView } from "./edit-banner-view";

const push = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: jest.fn() }),
  usePathname: () => "/banners/id/edit",
  useSearchParams: () => new URLSearchParams(""),
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const c = dict.canon;
const WRITER = { permissions: [PERM.bannersWrite] };
const ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OPENED_AT = "2026-08-09T00:00:00.000Z";
const FRESH_AT = "2026-08-10T12:00:00.000Z";

const BANNER = {
  id: ID,
  placement: "HERO_SLIDE",
  title: "Аксесуари для вашого iPhone",
  subtitle: null,
  imageUrl: null,
  imageBlurDataUrl: null,
  ctaLabel: "До каталогу",
  ctaHref: "/products",
  theme: null,
  sortOrder: 0,
  status: "DRAFT",
  publishedAt: null,
  scheduledAt: null,
  scheduledUntil: null,
  createdAt: OPENED_AT,
  updatedAt: OPENED_AT,
};

function enforcingServer() {
  const served = { current: BANNER };
  const puts: Record<string, unknown>[] = [];
  server.use(
    http.get("*/api/admin/banners/:id", () =>
      HttpResponse.json({ data: served.current }),
    ),
    http.get("*/api/admin/banners", () =>
      HttpResponse.json({ data: [served.current] }),
    ),
    http.put("*/api/admin/banners/:id", async ({ request }) => {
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
    // The colleague changed the button text in another tab.
    colleague: () => {
      served.current = {
        ...BANNER,
        ctaLabel: "Дивитись усе",
        updatedAt: FRESH_AT,
      };
    },
  };
}

const titleField = () =>
  screen.getByRole("textbox", { name: new RegExp(dict.bannerForm.title) });
const saveButton = () => screen.getByRole("button", { name: dict.common.save });

async function renderGuarded() {
  renderWithProviders(
    <UnsavedChangesProvider>
      {/* A menu link; its own preventDefault keeps jsdom from navigating
          once the guard lets a clean form go. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/orders" onClick={(event) => event.preventDefault()}>
        Замовлення
      </a>
      <EditBannerView bannerId={ID} />
    </UnsavedChangesProvider>,
    { auth: WRITER },
  );
  await waitFor(() => expect(titleField()).toHaveValue(BANNER.title));
}

async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.type(titleField(), " 16");
  await user.click(saveButton());
}

beforeEach(() => {
  push.mockClear();
  (toast.error as jest.Mock).mockClear();
});

describe("EditBannerView — a colleague saved first (TASK-2537)", () => {
  it("shows the panel in the bar, keeps the edit, sends no toast and stays", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(titleField()).toHaveValue(`${BANNER.title} 16`);
    expect(saveButton()).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(titleField()).toHaveValue(BANNER.title));
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched button text", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(titleField()).toHaveValue(`${BANNER.title} 16`);

    await user.click(saveButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/banners"));
    expect(puts[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      title: `${BANNER.title} 16`,
      ctaLabel: "Дивитись усе",
    });
  });
});

describe("EditBannerView — leaving with an unsaved edit (TASK-2538)", () => {
  it("a clean form leaves at once; a dirty one asks", async () => {
    const user = userEvent.setup();
    enforcingServer();
    await renderGuarded();

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.type(titleField(), " 16");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
  });
});
