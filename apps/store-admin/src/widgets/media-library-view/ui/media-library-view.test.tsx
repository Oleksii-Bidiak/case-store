/**
 * `MediaLibraryView` — the media library screen (TASK-441, plan 177).
 *
 * The cases below are the ones where this screen can quietly do the wrong thing:
 * what it ASKS the server for (a search that never leaves the browser looks
 * identical to a library with nothing in it), whether a dropped batch really
 * becomes one request per file in the order it was dropped, whether the
 * self-saving alt field survives its own save landing back in the cache, and
 * whether a refused delete tells the operator WHERE the picture is still used
 * instead of only that it failed.
 */

import { http, HttpResponse } from "msw";
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { PERM } from "@/entities/permission";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import {
  makeMediaAsset,
  stubMediaLibrary,
} from "@/features/media-picker/model/media-picker.fixture";
import { MediaLibraryView } from "./media-library-view";

const t = dict.mediaLibrary;

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// jsdom mounts no app router, and this screen both reads `?search=`/`?page=`
// and writes them back — so both ends need a stub.
const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams("");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => "/media",
  useSearchParams: () => mockSearchParams,
}));

beforeEach(() => {
  mockReplace.mockClear();
  mockSearchParams = new URLSearchParams("");
});

interface Usage {
  kind: string;
  entityId: string;
  label: string;
}

interface Asset {
  id: string;
  url: string;
  blurDataUrl: string | null;
  width: number;
  height: number;
  bytes: number;
  mime: string;
  alt: string | null;
  tags: string[];
  uploadedById: string | null;
  originalFilename: string | null;
  originalMime: string | null;
  usedInCount: number;
  createdAt: string;
  updatedAt: string;
}

function makeAsset(id: string, overrides: Partial<Asset> = {}): Asset {
  return {
    id,
    url: `http://localhost:3001/uploads/media/${id}.webp`,
    blurDataUrl: null,
    width: 2000,
    height: 1333,
    bytes: 184320,
    mime: "image/webp",
    alt: null,
    tags: [],
    uploadedById: null,
    originalFilename: null,
    originalMime: null,
    usedInCount: 0,
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-01T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * A small in-memory stand-in for the media API: the tests that delete or upload
 * need the NEXT list read to disagree with the first one, which a fixed fixture
 * cannot express.
 */
function stubMedia(initial: Asset[] = []) {
  const state = {
    assets: [...initial],
    /** Usage per asset id, as `GET /:id` reports it. */
    usage: {} as Record<string, Usage[]>,
    /** Status the next DELETE answers with. */
    deleteStatus: 204,
  };
  const listRequests: URL[] = [];
  const uploadedNames: string[] = [];
  /** PATCH bodies without their lock token — that one goes to `tokens`. */
  const patches: { id: string; body: unknown }[] = [];
  const tokens: string[] = [];
  /** Every write moves `updatedAt`, like the API (TASK-2537). */
  let clock = 0;
  const nextUpdatedAt = () =>
    new Date(Date.UTC(2026, 9, 1, 10, 0, ++clock)).toISOString();
  /** A colleague's save in another tab: the server moves on, the cache does not. */
  const colleague = (id: string, change: Partial<Asset>) => {
    state.assets = state.assets.map((asset) =>
      asset.id === id
        ? { ...asset, ...change, updatedAt: nextUpdatedAt() }
        : asset,
    );
  };

  const detailOf = (id: string) => {
    const asset = state.assets.find((one) => one.id === id);
    if (!asset) return null;
    return { ...asset, usedIn: state.usage[id] ?? [] };
  };

  server.use(
    http.get("*/api/admin/media", ({ request }) => {
      listRequests.push(new URL(request.url));
      return HttpResponse.json({
        data: state.assets,
        meta: {
          total: state.assets.length,
          page: 1,
          limit: 20,
          totalPages: Math.max(1, Math.ceil(state.assets.length / 20)),
        },
      });
    }),
    http.post("*/api/admin/media", async ({ request }) => {
      const form = await request.formData();
      const file = form.get("file");
      uploadedNames.push(file instanceof File ? file.name : String(file));
      const created = makeAsset(`up-${uploadedNames.length}`);
      state.assets = [created, ...state.assets];
      return HttpResponse.json({ data: { ...created, usedIn: [] } });
    }),
    http.get("*/api/admin/media/:id", ({ params }) => {
      const detail = detailOf(String(params.id));
      return detail
        ? HttpResponse.json({ data: detail })
        : new HttpResponse(null, { status: 404 });
    }),
    http.patch("*/api/admin/media/:id", async ({ params, request }) => {
      const id = String(params.id);
      const { expectedUpdatedAt, ...body } = (await request.json()) as {
        alt?: string;
        tags?: string[];
        expectedUpdatedAt?: string;
      };
      patches.push({ id, body });
      tokens.push(expectedUpdatedAt ?? "");
      // TASK-2537: the token must name the version the server holds.
      const current = state.assets.find((asset) => asset.id === id);
      if (current && expectedUpdatedAt !== current.updatedAt) {
        return HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        );
      }
      state.assets = state.assets.map((asset) =>
        asset.id === id
          ? {
              ...asset,
              // The API stores "no alt text", not the empty string.
              alt:
                body.alt === undefined ? asset.alt : (body.alt ?? "") || null,
              tags: body.tags ?? asset.tags,
              updatedAt: nextUpdatedAt(),
            }
          : asset,
      );
      return HttpResponse.json({ data: detailOf(id) });
    }),
    http.delete("*/api/admin/media/:id", ({ params }) => {
      const id = String(params.id);
      if (state.deleteStatus !== 204) {
        return HttpResponse.json(
          {
            statusCode: state.deleteStatus,
            // TASK-2517: the stable code the dialog keys on.
            ...(state.deleteStatus === 409 ? { error: "MEDIA_IN_USE" } : {}),
            message: "This image is still used in 1 place(s)",
          },
          { status: state.deleteStatus },
        );
      }
      state.assets = state.assets.filter((asset) => asset.id !== id);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  return { state, listRequests, uploadedNames, patches, tokens, colleague };
}

/** Render the library for a manager holding exactly `permissions`. */
function renderLibrary(
  permissions: string[] = [PERM.mediaRead, PERM.mediaWrite],
) {
  return renderWithProviders(
    <WithAuth isOwner={false} permissions={permissions}>
      <MediaLibraryView />
    </WithAuth>,
  );
}

/** Drop files onto the zone — `userEvent` has no drop helper. */
function dropFiles(files: File[]) {
  fireEvent.drop(screen.getByTestId("media-drop-zone"), {
    dataTransfer: { files, items: [], types: ["Files"] },
  });
}

const makeFile = (name: string) =>
  new File(["png-bytes"], name, { type: "image/png" });

/** Open the card for `name` and wait for its detail to land. */
async function openCard(name: string) {
  await userEvent.click(
    await screen.findByRole("button", { name: t.openCardAria(name) }),
  );
  return screen.findByRole("dialog");
}

describe("MediaLibraryView — the grid", () => {
  it("renders one card per asset, named by its alt text", async () => {
    stubMedia([
      makeAsset("a1", { alt: "Чохол MagSafe", usedInCount: 2 }),
      makeAsset("a2", { alt: "Банер літнього розпродажу", tags: ["банер"] }),
    ]);

    renderLibrary();

    expect(
      await screen.findByRole("button", {
        name: t.openCardAria("Чохол MagSafe"),
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: t.openCardAria("Банер літнього розпродажу"),
      }),
    ).toBeInTheDocument();
    // The badge is what tells an operator, before opening anything, which
    // pictures are safe to delete.
    expect(screen.getByText(t.usedInBadge(2))).toBeInTheDocument();
    expect(screen.getByText(t.unusedBadge)).toBeInTheDocument();
  });

  it("falls back to the file name when an asset has no alt text yet", async () => {
    stubMedia([makeAsset("a1")]);

    renderLibrary();

    // Freshly dropped photos have no alt on any of them; a grid of buttons all
    // named alike is unusable with a screen reader.
    expect(
      await screen.findByRole("button", { name: t.openCardAria("a1.webp") }),
    ).toBeInTheDocument();
    // With media:write the empty line is a call to action (МТ1).
    expect(screen.getByText(t.noAltAdd)).toBeInTheDocument();
  });

  it("announces a tile's state after its name, not only inside the dialog (TASK-1746)", async () => {
    stubMedia([
      makeAsset("a1"),
      makeAsset("a2", {
        alt: "Банер",
        usedInCount: 3,
        tags: ["літо"],
        uploadedById: "u1",
      }),
    ]);

    renderLibrary();

    // The name stays short — action + which picture; the state is the
    // description, read right after it, so a missing alt is heard on the grid.
    const bare = await screen.findByRole("button", {
      name: t.openCardAria("a1.webp"),
    });
    expect(bare).toHaveAccessibleDescription(
      expect.stringContaining(t.noAltAdd),
    );
    expect(bare).toHaveAccessibleDescription(
      expect.stringContaining(t.unusedBadge),
    );

    const used = screen.getByRole("button", { name: t.openCardAria("Банер") });
    expect(used).toHaveAccessibleDescription(
      expect.stringContaining(t.usedInBadge(3)),
    );
    expect(used).toHaveAccessibleDescription(
      expect.stringContaining(`${t.cardDimensions(2000, 1333)} · 180 КБ`),
    );
    expect(used).toHaveAccessibleDescription(expect.stringContaining("літо"));
  });

  it("shows the empty state when the library holds nothing", async () => {
    stubMedia([]);

    renderLibrary();

    expect(await screen.findByText(t.empty)).toBeInTheDocument();
  });

  it("distinguishes an empty library from a search that matched nothing", async () => {
    mockSearchParams = new URLSearchParams("search=нічого");
    stubMedia([]);

    renderLibrary();

    expect(
      await screen.findByText(dict.common.table.emptyFiltered),
    ).toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
  });
});

describe("MediaLibraryView — search", () => {
  it("asks the API for the term the URL carries", async () => {
    mockSearchParams = new URLSearchParams("search=iphone");
    const { listRequests } = stubMedia([makeAsset("a1", { alt: "iPhone" })]);

    renderLibrary();

    await waitFor(() => expect(listRequests).toHaveLength(1));
    expect(listRequests[0].searchParams.get("search")).toBe("iphone");
    expect(listRequests[0].searchParams.get("page")).toBe("1");
    expect(listRequests[0].searchParams.get("limit")).toBe("20");
  });

  it("writes what the operator typed into the URL, resetting the page", async () => {
    mockSearchParams = new URLSearchParams("page=3");
    stubMedia([makeAsset("a1")]);

    renderLibrary();

    await userEvent.type(
      await screen.findByRole("searchbox", { name: t.searchAria }),
      "банер",
    );

    // Debounced — the assertion waits it out rather than asserting per keystroke.
    await waitFor(() => expect(mockReplace).toHaveBeenCalled());
    // Page 3 of the old result set holds rows the new one does not have.
    expect(mockReplace).toHaveBeenLastCalledWith(
      "/media?search=%D0%B1%D0%B0%D0%BD%D0%B5%D1%80",
    );
  });
});

describe("MediaLibraryView — batch upload", () => {
  it("sends one request per dropped file, in the order they were dropped", async () => {
    const { uploadedNames } = stubMedia([]);

    renderLibrary();
    await screen.findByText(t.empty);

    dropFiles([makeFile("a.png"), makeFile("b.png"), makeFile("c.png")]);

    await waitFor(() => expect(uploadedNames).toHaveLength(3));
    // One file each — that is what buys a per-file outcome and a per-file retry.
    expect(uploadedNames).toEqual(["a.png", "b.png", "c.png"]);
    expect(await screen.findByText(t.queueProgress(3, 3))).toBeInTheDocument();
  });

  it("keeps the file picker as the keyboard path next to the drop zone", async () => {
    stubMedia([]);

    renderLibrary();

    // There is no keyboard equivalent to dragging a file off a desktop, so the
    // button must never be replaced by the zone.
    expect(
      await screen.findByRole("group", { name: t.dropZoneAria }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t.upload })).toBeInTheDocument();
  });
});

describe("MediaLibraryView — editing alt text", () => {
  it("saves what was typed and survives the saved row landing back in the cache", async () => {
    const { patches } = stubMedia([makeAsset("a1")]);

    renderLibrary();
    const dialog = await openCard("a1.webp");

    const altInput = await within(dialog).findByLabelText(t.altLabel);
    await userEvent.type(altInput, "Чохол MagSafe");

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ id: "a1", body: { alt: "Чохол MagSafe" } });

    // The save writes the server's answer straight into the query cache, so the
    // field is re-rendered with a `value` that arrived asynchronously — the
    // exact moment a `key`-remount or an unguarded `useState` seed would throw
    // away focus and whatever was typed since.
    expect(await within(dialog).findByText(t.saved)).toBeInTheDocument();
    expect(altInput).toHaveValue("Чохол MagSafe");
    expect(altInput).toHaveFocus();

    // Still typing afterwards keeps working, against the same mounted input.
    await userEvent.type(altInput, ", чорний");
    expect(altInput).toHaveValue("Чохол MagSafe, чорний");
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].body).toEqual({ alt: "Чохол MagSafe, чорний" });
  });
});

describe("MediaLibraryView — editing tags", () => {
  it("collapses case-insensitive duplicates the way the API does", async () => {
    const { patches } = stubMedia([makeAsset("a1")]);

    renderLibrary();
    const dialog = await openCard("a1.webp");

    // Tags are chips now (МТ5): a comma or Enter closes one and saves.
    await userEvent.type(
      await within(dialog).findByLabelText(t.tagsLabel),
      "Банер, банер, iphone{Enter}",
    );

    await waitFor(() => expect(patches).toHaveLength(2));
    // «Банер» and «банер» are one tag — a library where they are two is a
    // library whose filtering silently misses half the assets. The duplicate
    // costs no request at all.
    expect(patches[0].body).toEqual({ tags: ["Банер"] });
    expect(patches[1].body).toEqual({ tags: ["Банер", "iphone"] });
    expect(
      within(dialog).getByRole("button", { name: t.tagRemoveAria("iphone") }),
    ).toBeInTheDocument();
  });

  it("explains an over-long tag list instead of letting the API 400", async () => {
    const { patches } = stubMedia([makeAsset("a1")]);

    renderLibrary();
    const dialog = await openCard("a1.webp");

    const tagsInput = await within(dialog).findByLabelText(t.tagsLabel);
    // 21 tags pasted at once — one past the cap the DTO enforces.
    fireEvent.change(tagsInput, {
      target: {
        value: Array.from({ length: 21 }, (_, i) => `тег${i}`).join(", ") + ",",
      },
    });

    expect(await within(dialog).findByText(t.tagsInvalid)).toBeInTheDocument();
    // Nothing was sent: a rejected list is caught before it costs a request.
    expect(patches).toHaveLength(0);
  });

  it("asks before closing over a value that was not saved, and closes a saved one at once (TASK-2538)", async () => {
    stubMedia([makeAsset("a1")]);
    renderWithProviders(
      <UnsavedChangesProvider>
        <WithAuth
          isOwner={false}
          permissions={[PERM.mediaRead, PERM.mediaWrite]}
        >
          <MediaLibraryView />
        </WithAuth>
      </UnsavedChangesProvider>,
    );

    // Nothing typed: Esc closes straight away.
    await openCard("a1.webp");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // A tag list the API would refuse stays on screen, unsaved.
    const dialog = await openCard("a1.webp");
    fireEvent.change(await within(dialog).findByLabelText(t.tagsLabel), {
      target: {
        value: Array.from({ length: 21 }, (_, i) => `тег${i}`).join(", ") + ",",
      },
    });
    await within(dialog).findByText(t.tagsInvalid);
    await userEvent.keyboard("{Escape}");

    expect(
      await screen.findByText(dict.canon.unsavedLeaveTitle),
    ).toBeInTheDocument();
    expect(screen.getByText(t.tagsInvalid)).toBeInTheDocument();
  });
});

describe("MediaLibraryView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;

  it("consecutive autosaves each carry the token the previous answer gave", async () => {
    const { patches, tokens } = stubMedia([makeAsset("a1")]);

    renderLibrary();
    const dialog = await openCard("a1.webp");

    // Two chips in one go and then the alt: three saves back to back.
    await userEvent.type(
      await within(dialog).findByLabelText(t.tagsLabel),
      "Банер, iphone{Enter}",
    );
    await userEvent.type(within(dialog).getByLabelText(t.altLabel), "Чохол");
    await userEvent.tab();

    await waitFor(() => expect(patches).toHaveLength(3));
    expect(new Set(tokens).size).toBe(3);
    expect(tokens[0]).toBe("2026-09-01T10:00:00.000Z");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  async function typeAltOverColleague() {
    const stub = stubMedia([makeAsset("a1", { tags: ["старий"] })]);
    renderWithProviders(
      <UnsavedChangesProvider>
        <WithAuth
          isOwner={false}
          permissions={[PERM.mediaRead, PERM.mediaWrite]}
        >
          <MediaLibraryView />
        </WithAuth>
      </UnsavedChangesProvider>,
    );
    const dialog = await openCard("a1.webp");
    const alt = await within(dialog).findByLabelText(t.altLabel);
    // The colleague retagged the picture after this dialog read it.
    stub.colleague("a1", { tags: ["новий"] });
    await userEvent.type(alt, "Мій опис");
    await userEvent.tab();
    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    return { ...stub, dialog, alt };
  }

  it("a stale save opens the panel and keeps what was typed; closing asks", async () => {
    const { alt, patches } = await typeAltOverColleague();

    expect(patches).toHaveLength(1);
    expect(alt).toHaveValue("Мій опис");
    expect(screen.queryByText(t.saved)).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
  });

  it("«Перечитати» shows the asset as it is now and drops the draft", async () => {
    const { dialog, alt, patches } = await typeAltOverColleague();

    await userEvent.click(
      within(dialog).getByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(alt).toHaveValue(""));
    expect(
      within(dialog).getByRole("button", { name: t.tagRemoveAria("новий") }),
    ).toBeInTheDocument();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(patches).toHaveLength(1);
  });

  it("«Залишити мої зміни» sends the draft again against the fresh version", async () => {
    const { dialog, alt, patches, tokens, state } =
      await typeAltOverColleague();

    await userEvent.click(
      within(dialog).getByRole("button", { name: c.staleWriteKeepMine }),
    );

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].body).toEqual({ alt: "Мій опис" });
    expect(tokens[1]).not.toBe(tokens[0]);
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(alt).toHaveValue("Мій опис");
    // The colleague's tags survive: only the alt was sent.
    expect(state.assets[0]).toMatchObject({
      alt: "Мій опис",
      tags: ["новий"],
    });
    expect(
      within(dialog).getByRole("button", { name: t.tagRemoveAria("новий") }),
    ).toBeInTheDocument();
  });
});

describe("MediaLibraryView — deleting", () => {
  it("removes the card once the API accepts the delete", async () => {
    stubMedia([makeAsset("a1", { alt: "Зайве фото" })]);

    renderLibrary();
    const dialog = await openCard("Зайве фото");

    expect(within(dialog).getByText(t.usageEmpty)).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.delete }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.deleteConfirm }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: t.openCardAria("Зайве фото") }),
      ).not.toBeInTheDocument(),
    );
    expect(await screen.findByText(t.empty)).toBeInTheDocument();
  });

  it("refuses to offer a delete for an asset that is already in use", async () => {
    const stub = stubMedia([
      makeAsset("a1", { alt: "Логотип", usedInCount: 1 }),
    ]);
    stub.state.usage.a1 = [
      { kind: "BRAND_LOGO", entityId: "b1", label: "Apple" },
    ];

    renderLibrary();
    const dialog = await openCard("Логотип");

    expect(
      await within(dialog).findByText(
        t.usageRow(dict.mediaLibrary.usageKinds.BRAND_LOGO, "Apple"),
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: t.delete }),
    ).toBeDisabled();
    // The reason sits next to the button, with the count (МТ6).
    expect(within(dialog).getByText(t.deleteBlocked(1))).toBeInTheDocument();
  });

  it("names every place the picture is used when the API answers 409", async () => {
    const stub = stubMedia([makeAsset("a1", { alt: "Спільне фото" })]);
    // Nothing used it when the card opened…
    stub.state.deleteStatus = 409;

    renderLibrary();
    const dialog = await openCard("Спільне фото");
    await within(dialog).findByText(t.usageEmpty);

    // …and by the time the delete lands, someone has attached it twice.
    stub.state.usage.a1 = [
      { kind: "PRODUCT_IMAGE", entityId: "p1", label: "iPhone 16 Pro" },
      { kind: "BANNER_IMAGE", entityId: "n1", label: "Літній розпродаж" },
    ];

    await userEvent.click(
      within(dialog).getByRole("button", { name: t.delete }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.deleteConfirm }),
    );

    // The refusal is the LIST, not "не вдалося видалити".
    expect(
      await within(dialog).findByText(t.conflictHeading),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText(
        t.usageRow(dict.mediaLibrary.usageKinds.PRODUCT_IMAGE, "iPhone 16 Pro"),
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        t.usageRow(
          dict.mediaLibrary.usageKinds.BANNER_IMAGE,
          "Літній розпродаж",
        ),
      ),
    ).toBeInTheDocument();
    // Nothing was deleted, and the delete is now correctly refused: the confirm
    // step is dismissed and the button is disabled against the fresh usage.
    expect(
      within(dialog).queryByRole("button", { name: t.deleteConfirm }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: t.delete }),
    ).toBeDisabled();
  });
});

describe("MediaLibraryView — without media:write", () => {
  it("keeps the library readable but offers no upload and no delete", async () => {
    stubMedia([makeAsset("a1", { alt: "Чужий банер" })]);

    renderLibrary([PERM.mediaRead]);

    // Reading is the whole point of the read key.
    const card = await screen.findByRole("button", {
      name: t.openCardAria("Чужий банер"),
    });
    expect(screen.getByText(t.readOnlyHint)).toBeInTheDocument();

    // Nothing that writes.
    expect(screen.queryByTestId("media-drop-zone")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: t.upload }),
    ).not.toBeInTheDocument();

    await userEvent.click(card);
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: t.delete }),
    ).not.toBeInTheDocument();
    // The metadata is visible, but read-only.
    expect(await within(dialog).findByLabelText(t.altLabel)).toBeDisabled();
  });
});

// ── Wave 198, MediaProposal МТ1–МТ12 (TASK-1077) ───────────────────────────

describe("MediaLibraryView — header and cards (МТ1)", () => {
  it("puts «Завантажити файли» in the page header, next to the heading", async () => {
    stubMedia([]);

    renderLibrary();

    const heading = await screen.findByRole("heading", {
      level: 2,
      name: t.heading,
    });
    const header = heading.closest("header");
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("button", { name: t.upload }),
    ).toBeInTheDocument();
  });

  it("gives an uploaded file its dimensions, weight and date on the card", async () => {
    stubMedia([
      makeAsset("a1", {
        alt: "Банер",
        uploadedById: "u1",
        width: 2000,
        height: 1333,
        bytes: 184320,
        createdAt: "2026-09-01T10:00:00.000Z",
      }),
    ]);

    renderLibrary();

    expect(
      await screen.findByText(
        `${t.cardDimensions(2000, 1333)} · 180 КБ · 01.09.2026`,
      ),
    ).toBeInTheDocument();
  });

  it("says a backfilled asset came from the catalogue instead of «невідомо · невідомо»", async () => {
    stubMedia([
      makeAsset("a1", {
        alt: "Навушники",
        uploadedById: null,
        width: 0,
        height: 0,
        bytes: 0,
        createdAt: "2026-09-14T10:00:00.000Z",
      }),
    ]);

    renderLibrary();

    expect(await screen.findByText(t.importedSource)).toBeInTheDocument();
    expect(screen.getByText("14.09.2026")).toBeInTheDocument();
    expect(screen.queryByText(/невідомо/)).not.toBeInTheDocument();
  });

  it("asks for a description only when the operator can add one", async () => {
    stubMedia([makeAsset("a1")]);

    renderLibrary([PERM.mediaRead]);

    expect(await screen.findByText(t.noAlt)).toBeInTheDocument();
    expect(screen.queryByText(t.noAltAdd)).not.toBeInTheDocument();
  });
});

describe("MediaLibraryView — uploading (МТ3, МТ4)", () => {
  it("uploads files dropped anywhere on the page, not only on the strip", async () => {
    const { uploadedNames } = stubMedia([]);

    renderLibrary();
    await screen.findByText(t.empty);

    fireEvent.drop(document.body, {
      dataTransfer: {
        files: [makeFile("anywhere.png")],
        items: [],
        types: ["Files"],
      },
    });

    await waitFor(() => expect(uploadedNames).toEqual(["anywhere.png"]));
  });

  it("covers the page with a drop overlay while files are dragged over it", async () => {
    stubMedia([]);

    renderLibrary();
    await screen.findByText(t.empty);

    fireEvent.dragEnter(document.body, {
      dataTransfer: { files: [], items: [{}, {}], types: ["Files"] },
    });

    expect(await screen.findByText(t.dropZoneActive)).toBeInTheDocument();
    expect(
      screen.getByText(`${t.dropOverlayCount(2)} · ${t.dropOverlayHint}`),
    ).toBeInTheDocument();
  });

  it("shows a file as a tile in the grid while it uploads, then marks the asset «Нове»", async () => {
    const stub = stubMedia([makeAsset("old", { alt: "Старе фото" })]);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post("*/api/admin/media", async ({ request }) => {
        const form = await request.formData();
        const file = form.get("file");
        stub.uploadedNames.push(file instanceof File ? file.name : "");
        await gate;
        const created = makeAsset("fresh", { alt: "Свіже фото" });
        stub.state.assets = [created, ...stub.state.assets];
        return HttpResponse.json({ data: { ...created, usedIn: [] } });
      }),
    );

    renderLibrary();
    await screen.findByRole("button", { name: t.openCardAria("Старе фото") });

    dropFiles([makeFile("fresh.png")]);

    // The tile is in the grid at once, named by the file being sent.
    const grid = screen.getByRole("list", { name: t.gridAria });
    expect(await within(grid).findByText("fresh.png")).toBeInTheDocument();
    expect(
      within(grid).getByText(t.pendingUploading(null)),
    ).toBeInTheDocument();

    release();

    const card = await screen.findByRole("button", {
      name: t.openCardAria("Свіже фото"),
    });
    expect(within(card).getByText(t.newBadge)).toBeInTheDocument();
    // Only what arrived now is new.
    expect(
      within(
        screen.getByRole("button", { name: t.openCardAria("Старе фото") }),
      ).queryByText(t.newBadge),
    ).not.toBeInTheDocument();
  });

  it("names a refused file with its reason above the grid and keeps both retries", async () => {
    stubMedia([]);
    server.use(
      http.post("*/api/admin/media", () =>
        HttpResponse.json(
          { statusCode: 415, message: "Unsupported" },
          { status: 415 },
        ),
      ),
    );

    renderLibrary();
    await screen.findByText(t.empty);

    dropFiles([makeFile("catalogue-scan.pdf")]);

    // Visible above the grid — not only in the screen-reader announcement.
    const summary = await screen.findByRole("region", {
      name: t.queueHeading,
    });
    expect(
      await within(summary).findByText(
        `catalogue-scan.pdf — ${t.errorUnsupportedType}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(summary).getByText(t.queueProgress(0, 1)),
    ).toBeInTheDocument();
    expect(
      within(summary).getByRole("button", { name: t.retryAll }),
    ).toBeInTheDocument();
    expect(
      within(summary).getByRole("button", { name: t.retry }),
    ).toBeInTheDocument();
    expect(
      within(summary).getByRole("button", { name: t.clearQueue }),
    ).toBeInTheDocument();
  });
});

describe("MediaLibraryView — the asset dialog (МТ5–МТ9)", () => {
  it("lists what is known about the file, and that an imported one was never measured", async () => {
    stubMedia([
      makeAsset("a1", {
        alt: "Імпортоване",
        uploadedById: null,
        width: 0,
        height: 0,
        bytes: 0,
      }),
    ]);

    renderLibrary();
    const dialog = await openCard("Імпортоване");

    expect(
      await within(dialog).findByText(t.importedSource),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(t.notMeasured)).toBeInTheDocument();
    expect(within(dialog).getByText("WebP")).toBeInTheDocument();
  });

  it("removes a tag chip and saves the shorter list", async () => {
    const { patches } = stubMedia([
      makeAsset("a1", { alt: "Банер", tags: ["банер", "осінь"] }),
    ]);

    renderLibrary();
    const dialog = await openCard("Банер");

    await userEvent.click(
      await within(dialog).findByRole("button", {
        name: t.tagRemoveAria("банер"),
      }),
    );

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0].body).toEqual({ tags: ["осінь"] });
  });

  it("links every usage the operator may open, and only those", async () => {
    const stub = stubMedia([
      makeAsset("a1", { alt: "Спільне", usedInCount: 2 }),
    ]);
    stub.state.usage.a1 = [
      { kind: "PRODUCT_IMAGE", entityId: "p1", label: "AirPods Pro 2" },
      { kind: "BANNER_IMAGE", entityId: "n1", label: "Осінній розпродаж" },
    ];

    renderLibrary([PERM.mediaRead, PERM.mediaWrite, PERM.productsRead]);
    const dialog = await openCard("Спільне");

    const productLink = await within(dialog).findByRole("link", {
      name: t.usageOpenAria(t.usageKinds.PRODUCT_IMAGE, "AirPods Pro 2"),
    });
    expect(productLink).toHaveAttribute("href", "/products/p1");
    // No banners:write — the row is still listed, but not as a dead link.
    expect(
      within(dialog).getByText(
        t.usageRow(t.usageKinds.BANNER_IMAGE, "Осінній розпродаж"),
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("link", {
        name: t.usageOpenAria(t.usageKinds.BANNER_IMAGE, "Осінній розпродаж"),
      }),
    ).not.toBeInTheDocument();
  });

  it("copies the file's public address", async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    stubMedia([makeAsset("a1", { alt: "Посилання" })]);

    renderLibrary();
    const dialog = await openCard("Посилання");

    await userEvent.click(
      await within(dialog).findByRole("button", { name: t.copyLink }),
    );

    expect(writeText).toHaveBeenCalledWith(
      "http://localhost:3001/uploads/media/a1.webp",
    );
  });

  it("keeps «Відкрити оригінал» and a read-only tag field without media:write", async () => {
    stubMedia([makeAsset("a1", { alt: "Чуже", tags: ["банер"] })]);

    renderLibrary([PERM.mediaRead]);
    const dialog = await openCard("Чуже");

    expect(
      await within(dialog).findByRole("link", { name: t.openOriginal }),
    ).toHaveAttribute("href", "http://localhost:3001/uploads/media/a1.webp");
    expect(within(dialog).getByText("банер")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: t.tagRemoveAria("банер") }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText(t.tagsLabel)).toBeDisabled();
  });
});

describe("MediaLibraryView — views and sort (TASK-1730)", () => {
  const library = () => [
    makeMediaAsset("used", {
      alt: "Банер",
      usedInCount: 2,
      bytes: 100,
      createdAt: "2026-09-03T10:00:00.000Z",
    }),
    makeMediaAsset("free", {
      alt: "Вільне",
      bytes: 900,
      createdAt: "2026-09-02T10:00:00.000Z",
    }),
    makeMediaAsset("bare", {
      alt: null,
      usedInCount: 1,
      bytes: 500,
      createdAt: "2026-09-01T10:00:00.000Z",
    }),
  ];

  it("shows «Усі · Не використовуються · Без опису» with the counts the API reports", async () => {
    stubMediaLibrary(library());

    renderLibrary();

    const views = await screen.findByRole("radiogroup", { name: t.viewsAria });
    const all = within(views).getByRole("radio", {
      name: new RegExp(t.viewAll),
    });
    const unused = within(views).getByRole("radio", {
      name: new RegExp(t.viewUnused),
    });
    const noAlt = within(views).getByRole("radio", {
      name: new RegExp(t.viewNoAlt),
    });

    await waitFor(() => expect(all).toHaveTextContent("3"));
    expect(unused).toHaveTextContent("1");
    expect(noAlt).toHaveTextContent("1");
    expect(all).toBeChecked();
  });

  it("does not send a view or a sort the operator never chose", async () => {
    const { listRequests } = stubMediaLibrary(library());

    renderLibrary();

    await waitFor(() => expect(listRequests.length).toBeGreaterThan(0));
    expect(listRequests[0].searchParams.get("view")).toBeNull();
    expect(listRequests[0].searchParams.get("sort")).toBeNull();
  });

  it("asks the API for the view and sort the URL carries", async () => {
    mockSearchParams = new URLSearchParams("view=unused&sort=largest");
    const { listRequests } = stubMediaLibrary(library());

    renderLibrary();

    expect(
      await screen.findByRole("button", { name: t.openCardAria("Вільне") }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: t.openCardAria("Банер") }),
    ).not.toBeInTheDocument();
    expect(listRequests[0].searchParams.get("view")).toBe("unused");
    expect(listRequests[0].searchParams.get("sort")).toBe("largest");
    expect(
      screen.getByRole("radio", { name: new RegExp(t.viewUnused) }),
    ).toBeChecked();
    expect(
      screen.getByRole("combobox", { name: t.sortAria }),
    ).toHaveTextContent(t.sortLargest);
  });

  it("ignores a view or sort the API does not know", async () => {
    mockSearchParams = new URLSearchParams("view=bogus&sort=smallest");
    const { listRequests } = stubMediaLibrary(library());

    renderLibrary();

    await waitFor(() => expect(listRequests.length).toBeGreaterThan(0));
    expect(listRequests[0].searchParams.get("view")).toBeNull();
    expect(listRequests[0].searchParams.get("sort")).toBeNull();
    expect(
      screen.getByRole("radio", { name: new RegExp(t.viewAll) }),
    ).toBeChecked();
  });

  it("writes the chosen view into the URL, keeping the search and resetting the page", async () => {
    mockSearchParams = new URLSearchParams("search=x&page=3");
    stubMediaLibrary(library());

    renderLibrary();

    await userEvent.click(
      await screen.findByRole("radio", { name: new RegExp(t.viewNoAlt) }),
    );

    expect(mockReplace).toHaveBeenLastCalledWith("/media?search=x&view=noAlt");
  });

  it("drops ?view= when the operator goes back to «Усі»", async () => {
    mockSearchParams = new URLSearchParams("view=unused");
    stubMediaLibrary(library());

    renderLibrary();

    await userEvent.click(
      await screen.findByRole("radio", { name: new RegExp(t.viewAll) }),
    );

    expect(mockReplace).toHaveBeenLastCalledWith("/media");
  });

  it("writes the chosen sort into the URL and resets the page; «Спершу нові» is the default", async () => {
    mockSearchParams = new URLSearchParams("page=2");
    stubMediaLibrary(library());
    const user = userEvent.setup();

    renderLibrary();

    const sort = await screen.findByRole("combobox", { name: t.sortAria });
    expect(sort).toHaveTextContent(t.sortNewest);

    await user.click(sort);
    await user.click(screen.getByRole("option", { name: t.sortOldest }));

    expect(mockReplace).toHaveBeenLastCalledWith("/media?sort=oldest");
  });

  it("says why a view is empty instead of calling the library empty", async () => {
    mockSearchParams = new URLSearchParams("view=unused");
    stubMediaLibrary([
      makeMediaAsset("used", { alt: "Банер", usedInCount: 1 }),
    ]);

    renderLibrary();

    expect(await screen.findByText(t.emptyUnused)).toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
  });

  it("says every image has a description when the noAlt view is empty", async () => {
    mockSearchParams = new URLSearchParams("view=noAlt");
    stubMediaLibrary([makeMediaAsset("a", { alt: "Банер" })]);

    renderLibrary();

    expect(await screen.findByText(t.emptyNoAlt)).toBeInTheDocument();
  });
});

describe("MediaLibraryView — original file name (TASK-1731)", () => {
  it("puts the uploaded file's own name on the card's second line", async () => {
    stubMediaLibrary([
      makeMediaAsset("a1", {
        alt: "Банер",
        uploadedById: "admin-1",
        originalFilename: "autumn-sale-hero.jpg",
        originalMime: "image/jpeg",
      }),
    ]);

    renderLibrary();

    const card = await screen.findByRole("button", {
      name: t.openCardAria("Банер"),
    });
    expect(within(card).getByText("autumn-sale-hero.jpg")).toBeInTheDocument();
  });

  it("keeps «з каталогу (імпорт)» for an imported asset and shows no file line for an unknown name", async () => {
    stubMediaLibrary([
      makeMediaAsset("imp", { alt: "Імпорт", width: 0, height: 0, bytes: 0 }),
      makeMediaAsset("old", { alt: "Старе", uploadedById: "admin-1" }),
    ]);

    renderLibrary();

    const imported = await screen.findByRole("button", {
      name: t.openCardAria("Імпорт"),
    });
    expect(within(imported).getByText(t.importedSource)).toBeInTheDocument();
    const old = screen.getByRole("button", { name: t.openCardAria("Старе") });
    expect(within(old).queryByText(t.importedSource)).not.toBeInTheDocument();
    expect(within(old).queryByText(/\.webp$/)).not.toBeInTheDocument();
  });

  it("invites searching by file name", async () => {
    stubMediaLibrary([]);

    renderLibrary();

    expect(
      await screen.findByRole("searchbox", { name: t.searchAria }),
    ).toHaveAttribute("placeholder", "Опис, тег або назва файлу…");
  });

  it("says in the dialog what the file was before the pipeline re-encoded it", async () => {
    stubMedia([
      makeAsset("a1", {
        alt: "Банер",
        uploadedById: "admin-1",
        originalFilename: "Банер осінь.jpg",
        originalMime: "image/jpeg",
      }),
    ]);

    renderLibrary();
    const dialog = await openCard("Банер");

    expect(
      await within(dialog).findByText("Банер осінь.jpg"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(`WebP · ${t.convertedFrom("JPEG")}`),
    ).toBeInTheDocument();
  });

  it("says nothing about a conversion when the stored type is the uploaded one", async () => {
    stubMedia([
      makeAsset("g1", {
        alt: "Гіфка",
        uploadedById: "admin-1",
        mime: "image/gif",
        originalFilename: "spin.gif",
        originalMime: "image/gif",
      }),
    ]);

    renderLibrary();
    const dialog = await openCard("Гіфка");

    expect(await within(dialog).findByText("GIF")).toBeInTheDocument();
    expect(
      within(dialog).queryByText(new RegExp(t.convertedFrom("GIF"))),
    ).not.toBeInTheDocument();
  });
});
