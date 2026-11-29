import { http, HttpResponse, delay } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import {
  MEDIA_PERMISSIONS,
  makeMediaAsset,
  pickFromLibrary,
  stubMediaLibrary,
} from "@/features/media-picker/model/media-picker.fixture";
import { CategoryForm } from "./category-form";
import {
  categoryFormValuesToDto,
  type CategoryFormValues,
} from "../model/category-schema";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

/**
 * TASK-291 (§3.11): the parent <Select> is now fed from the COMPLETE admin tree
 * (`GET /api/categories/admin/tree`, nested `AdminCategoryTreeNodeEntity`), not
 * from the 100-row-capped flat admin list — so these stubs serve the tree.
 */
function makeCategoryRow(id: string, name: string) {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    description: null,
    image: null,
    parentId: null,
    depth: 1,
    sortOrder: 0,
    isActive: true,
    productCount: 0,
    metaTitle: null,
    metaDescription: null,
    updatedAt: "2026-06-01T10:00:00.000Z",
    children: [],
  };
}

/** Stub the parent-options query with the given categories. */
function stubCategories(
  rows = [
    makeCategoryRow(UUID_A, "Category A"),
    makeCategoryRow(UUID_B, "Category B"),
  ],
) {
  server.use(
    http.get("*/api/categories/admin/tree", () =>
      HttpResponse.json({ data: rows }),
    ),
  );
}

/** Open the parent Select and pick the option with the given visible name. */
async function selectParent(name: string) {
  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(await screen.findByRole("option", { name }));
}

/**
 * The name field. Its label carries the required « *» (form canon 1.5), which
 * is `aria-hidden` — so it is found by its ACCESSIBLE name, «Назва».
 */
const nameInput = () =>
  screen.getByRole("textbox", { name: dict.categoryForm.name });

/**
 * Wave 198 (КТ5): on an EXISTING category «SEO і соцмережі» starts folded to
 * a one-line summary; unfold it to reach the fields.
 */
async function openSeo() {
  await userEvent.click(
    screen.getByRole("button", { name: dict.canon.expand }),
  );
}

/** Click the form's submit button. */
async function submitForm() {
  await userEvent.click(
    screen.getByRole("button", { name: dict.categoryForm.submit }),
  );
}

describe("CategoryForm — media library picker (TASK-441)", () => {
  const TILE_URL = "http://localhost:3001/uploads/media/tile.webp";

  it("writes the picked asset's URL into the image field and submits it", async () => {
    stubCategories();
    stubMediaLibrary([
      makeMediaAsset("m1", { alt: "Плитка категорії", url: TILE_URL }),
    ]);
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm onSubmit={onSubmit} isPending={false} />,
      { auth: { permissions: MEDIA_PERMISSIONS } },
    );

    await userEvent.type(nameInput(), "Чохли");
    await pickFromLibrary("Плитка категорії");

    await waitFor(() =>
      expect(screen.getByLabelText(dict.categoryForm.image)).toHaveValue(
        TILE_URL,
      ),
    );

    await submitForm();

    // Reaching `onSubmit` is the part that matters: a value written outside the
    // form's own state would show on screen and then not be saved.
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ image: TILE_URL });
  });

  it("offers no picker to an operator with no media keys", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    expect(
      screen.queryByRole("button", { name: dict.mediaPicker.trigger }),
    ).not.toBeInTheDocument();
    // The field itself is untouched — the old paths are still the whole feature.
    expect(screen.getByLabelText(dict.categoryForm.image)).toHaveValue("");
  });
});

describe("CategoryForm — parent persistence (TASK-149)", () => {
  it("CREATE: keeps the chosen parent through submit", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "New Category");
    await selectParent("Category A");
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: "New Category", parentId: UUID_A }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("CREATE: parent stays visible while the submit is pending", async () => {
    stubCategories();
    const { rerender } = renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    await selectParent("Category A");
    rerender(<CategoryForm onSubmit={jest.fn()} isPending />);

    expect(screen.getByRole("combobox")).toHaveTextContent("Category A");
  });

  // NOTE: what an earlier revision of this file dismissed here as a "jsdom-only
  // artifact" was the real TASK-201 bug: Radix's hidden native bubble <select>
  // ITSELF dispatches a `change` event whenever the controlled value changes —
  // in every environment, browsers included. If the value is seeded before the
  // matching <option> mounts (parent options still loading), the native select
  // coerces it to "" and Radix's autofill handler bounces that "" back through
  // onValueChange, clearing the seeded parent. The form now ignores that ""
  // bounce; the edit-mode parent assertions live in the TASK-201 block below.
  it("EDIT: re-seeds fields from defaultValues on mount", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await waitFor(() => expect(nameInput()).toHaveValue("Sub"));
  });

  it("EDIT: a re-render with the same id does NOT reset a new selection", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    const { rerender } = renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await selectParent("Category B");

    // Simulate a background refetch handing back a fresh defaultValues object
    // with the SAME entity id — Rule 2b must not clobber the in-progress edit.
    rerender(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: UUID_B }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("EDIT: changing the id prop re-seeds the form, same id does not (Rule 2b)", async () => {
    stubCategories();
    const nameField = () => nameInput();
    const { rerender } = renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "First", parentId: UUID_A }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await waitFor(() => expect(nameField()).toHaveValue("First"));

    // A background refetch (same id, fresh defaultValues object) must NOT clobber
    // an in-progress edit.
    await userEvent.clear(nameField());
    await userEvent.type(nameField(), "Edited");
    rerender(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "First", parentId: UUID_A }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );
    expect(nameField()).toHaveValue("Edited");

    // Navigating to a different category (id changes) DOES re-seed the form.
    rerender(
      <CategoryForm
        id="cat-2"
        defaultValues={{ name: "Second", parentId: UUID_B }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );
    await waitFor(() => expect(nameField()).toHaveValue("Second"));
  });
});

describe("CategoryForm — parent survives late-loading options (TASK-201)", () => {
  /** Stub the parent-options query with a delayed response. On a cold cache the
   *  edit form always mounts (and runs its id-keyed `reset()`) before the
   *  categories list arrives — this reproduces the QA sequence. */
  function stubCategoriesDelayed(ms = 75) {
    server.use(
      http.get("*/api/categories/admin/tree", async () => {
        await delay(ms);
        return HttpResponse.json({
          data: [
            makeCategoryRow(UUID_A, "Category A"),
            makeCategoryRow(UUID_B, "Category B"),
          ],
        });
      }),
    );
  }

  it("EDIT: parentId seeded before the options load survives through submit", async () => {
    stubCategoriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    // Options arrive AFTER reset(); the trigger must show the current parent
    // once they do (not "Root"), without the user touching the field.
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent("Category A"),
    );

    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: UUID_A }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("EDIT: changing the parent after the options load late still sticks", async () => {
    stubCategoriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent("Category A"),
    );

    await selectParent("Category B");
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: UUID_B }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("EDIT: explicitly choosing Root still clears the parent (guard must not block it)", async () => {
    stubCategoriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Sub", parentId: UUID_A }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveTextContent("Category A"),
    );

    await selectParent(dict.categoryForm.rootOption);
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: "" }),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("CategoryForm — order field removed, parent Select kept (TASK-291-K)", () => {
  it("renders no sort-order input at all", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    await screen.findByRole("combobox");
    // The order input was the form's only number input.
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Порядок/)).not.toBeInTheDocument();
  });

  it("submits without a sortOrder key (the DTO no longer accepts one)", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "New Category");
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const values = onSubmit.mock.calls[0][0] as CategoryFormValues;
    expect(values).not.toHaveProperty("sortOrder");
    expect(categoryFormValuesToDto(values)).not.toHaveProperty("sortOrder");
  });

  it("excludes self AND descendants from the parent options", async () => {
    const child = { ...makeCategoryRow(UUID_B, "Child B"), parentId: UUID_A };
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({
          data: [
            { ...makeCategoryRow(UUID_A, "Category A"), children: [child] },
          ],
        }),
      ),
    );
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        excludeParentId={UUID_A}
        defaultValues={{ name: "Sub" }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await userEvent.click(screen.getByRole("combobox"));

    expect(
      await screen.findByRole("option", { name: dict.categoryForm.rootOption }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Category A" }),
    ).not.toBeInTheDocument();
    // The descendant must be excluded too — reparenting under it would cycle.
    expect(
      screen.queryByRole("option", { name: "Child B" }),
    ).not.toBeInTheDocument();
  });
});

describe("CategoryForm — SERP snippet preview (TASK-268)", () => {
  const previewTitle = () => screen.getByTestId("seo-snippet-title");
  const previewHint = () => screen.getByTestId("seo-snippet-hint");
  const titleCounter = () => screen.getByTestId("seo-snippet-title-counter");

  it("derives the branded title from the category name when meta is blank", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "iPhone Cases" }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await openSeo();
    await waitFor(() =>
      expect(previewTitle()).toHaveTextContent("iPhone Cases | CaseStore"),
    );
    expect(previewHint()).toHaveTextContent(dict.seoSnippetPreview.hintDerived);
  });

  it("live-updates the preview to the typed meta title and counter", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "iPhone Cases" }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await openSeo();
    await userEvent.type(
      screen.getByLabelText(dict.categoryForm.metaTitle),
      "Best Cases",
    );

    await waitFor(() => expect(previewTitle()).toHaveTextContent("Best Cases"));
    expect(previewHint()).toHaveTextContent(dict.seoSnippetPreview.hintOwn);
    expect(titleCounter()).toHaveTextContent("10/60");
  });
});

describe("categoryFormValuesToDto — parent mapping (TASK-149)", () => {
  // TASK-291-K: `sortOrder` is no longer part of the form values (nor of
  // Create/UpdateCategoryDto) — sibling order is owned by the treegrid.
  const baseValues: CategoryFormValues = {
    name: "Cat",
    slug: "",
    description: "",
    image: "",
    parentId: "",
    isActive: true,
  };

  it("CREATE: blank parent → undefined (field omitted)", () => {
    const dto = categoryFormValuesToDto(baseValues);
    expect(dto.parentId).toBeUndefined();
  });

  it("UPDATE: blank parent → null (explicit clear)", () => {
    const dto = categoryFormValuesToDto(baseValues, { isUpdate: true });
    expect(dto.parentId).toBeNull();
  });

  it("passes a chosen parent through unchanged in both modes", () => {
    const values = { ...baseValues, parentId: UUID_A };
    expect(categoryFormValuesToDto(values).parentId).toBe(UUID_A);
    expect(categoryFormValuesToDto(values, { isUpdate: true }).parentId).toBe(
      UUID_A,
    );
  });
});

describe("categoryFormValuesToDto — SEO meta mapping (TASK-236)", () => {
  const baseValues: CategoryFormValues = {
    name: "Cat",
    slug: "",
    description: "",
    image: "",
    parentId: "",
    isActive: true,
    metaTitle: "",
    metaDescription: "",
  };

  it("CREATE: blank meta fields → undefined (omitted)", () => {
    const dto = categoryFormValuesToDto(baseValues);
    expect(dto.metaTitle).toBeUndefined();
    expect(dto.metaDescription).toBeUndefined();
  });

  it("UPDATE: blank meta fields → null (explicit clear)", () => {
    const dto = categoryFormValuesToDto(baseValues, { isUpdate: true });
    expect(dto.metaTitle).toBeNull();
    expect(dto.metaDescription).toBeNull();
  });

  it("passes provided meta values through, trimmed, in both modes", () => {
    const values = {
      ...baseValues,
      metaTitle: "  SEO Title  ",
      metaDescription: "  SEO description  ",
    };
    expect(categoryFormValuesToDto(values).metaTitle).toBe("SEO Title");
    expect(
      categoryFormValuesToDto(values, { isUpdate: true }).metaDescription,
    ).toBe("SEO description");
  });

  // TASK-437 — the tag list and the OG override, mapped exactly as in the
  // product form: an empty array on both verbs for a blank tag field, and the
  // undefined-on-create / null-on-update rule for the image.
  it("splits the comma-separated tag field and de-duplicates it", () => {
    const dto = categoryFormValuesToDto({
      ...baseValues,
      keywords: "чохли, cases ,  Чохли",
    });
    expect(dto.keywords).toEqual(["чохли", "cases"]);
  });

  it("sends an empty tag list for a blank field, and clears ogImage on UPDATE", () => {
    expect(categoryFormValuesToDto(baseValues).keywords).toEqual([]);
    expect(categoryFormValuesToDto(baseValues).ogImage).toBeUndefined();
    expect(
      categoryFormValuesToDto(baseValues, { isUpdate: true }).ogImage,
    ).toBeNull();
  });
});

describe("CategoryForm — SEO meta fields (TASK-236)", () => {
  it("CREATE: submits typed meta title and description", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "New Category");
    await userEvent.type(
      screen.getByLabelText(dict.categoryForm.metaTitle),
      "Best Cases",
    );
    await userEvent.type(
      screen.getByLabelText(dict.categoryForm.metaDescription),
      "Shop the best cases",
    );
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        metaTitle: "Best Cases",
        metaDescription: "Shop the best cases",
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("EDIT: seeds the meta fields from defaultValues", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{
          name: "Cases",
          metaTitle: "Seeded Title",
          metaDescription: "Seeded description",
        }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    // Folded, the section still says what is in it.
    await waitFor(() =>
      expect(
        screen.getByText(dict.categoryForm.seoSummary(true, 0, false)),
      ).toBeInTheDocument(),
    );
    await openSeo();
    await waitFor(() =>
      expect(screen.getByLabelText(dict.categoryForm.metaTitle)).toHaveValue(
        "Seeded Title",
      ),
    );
    expect(
      screen.getByLabelText(dict.categoryForm.metaDescription),
    ).toHaveValue("Seeded description");
  });

  // TASK-437 — the honest hint is the point of the field, so it is pinned here
  // too: a category page's card and its internal tags. TASK-1117: the hint no
  // longer promises search — nothing reads a category's tags yet.
  it("renders the tag and OG fields, with the honest «not searched yet» hint", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    const tags = screen.getByLabelText(dict.categoryForm.keywords);
    expect(tags).toBeInTheDocument();
    expect(screen.getByLabelText(dict.seoFields.ogImage)).toBeInTheDocument();
    expect(tags).toHaveAccessibleDescription(dict.categoryForm.keywordsHint);
    expect(
      screen.queryByText(dict.seoFields.keywordsHint),
    ).not.toBeInTheDocument();
  });
});

/* ───────────── wave 198: CategoriesProposal КТ5 (TASK-1052) ───────────── */

describe("CategoryForm — sections, one «Зберегти», the visibility switch (КТ5)", () => {
  const f = dict.categoryForm;
  const PARENT = UUID_A;
  const CHILD = UUID_B;

  /** Чохли (8 own products) ⟶ one child with 22: 30 in the subtree. */
  function stubTreeWithChild() {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({
          data: [
            {
              ...makeCategoryRow(PARENT, "Чохли"),
              productCount: 8,
              subtreeProductCount: 30,
              children: [
                {
                  ...makeCategoryRow(CHILD, "Чохли для iPhone"),
                  parentId: PARENT,
                  depth: 2,
                  productCount: 22,
                  subtreeProductCount: 22,
                },
              ],
            },
          ],
        }),
      ),
    );
  }

  it("indexes its sections — and only the ones it has", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    const nav = screen.getByRole("navigation", { name: f.sectionsAria });
    const links = within(nav)
      .getAllByRole("link")
      .map((a) => a.textContent);
    expect(links).toEqual([f.sectionMain, f.sectionImage, f.sectionSeo]);
    for (const link of within(nav).getAllByRole("link")) {
      const target = link.getAttribute("href")?.slice(1) ?? "";
      expect(document.getElementById(target)).not.toBeNull();
    }
  });

  it("slots extra sections between «Зображення» and SEO, in the index too", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        onSubmit={jest.fn()}
        isPending={false}
        extraSections={[
          {
            id: "x-attrs",
            label: f.sectionAttributes,
            node: <section id="x-attrs">attrs</section>,
          },
          {
            id: "x-addons",
            label: f.sectionAddons,
            node: <section id="x-addons">addons</section>,
          },
        ]}
      />,
    );

    const nav = screen.getByRole("navigation", { name: f.sectionsAria });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual([
      f.sectionMain,
      f.sectionImage,
      f.sectionAttributes,
      f.sectionAddons,
      f.sectionSeo,
    ]);
  });

  it("«Показувати на сайті» is a switch, submitted as isActive", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    const visible = screen.getByRole("switch", { name: f.active });
    expect(visible).toBeChecked();
    await userEvent.click(visible);
    expect(visible).not.toBeChecked();

    await userEvent.type(nameInput(), "Нова");
    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ isActive: false });
  });

  it("says what switching it off takes along — counted from the tree", async () => {
    stubTreeWithChild();
    renderWithProviders(
      <CategoryForm
        id={PARENT}
        defaultValues={{ name: "Чохли" }}
        excludeParentId={PARENT}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    const visible = screen.getByRole("switch", { name: f.active });
    await waitFor(() =>
      expect(visible).toHaveAccessibleDescription(f.hideConsequence(1, 30)),
    );
  });

  it("falls back to the general consequence on a new category", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    expect(
      screen.getByRole("switch", { name: f.active }),
    ).toHaveAccessibleDescription(f.hideConsequenceGeneric);
  });

  it("the sticky bar names the dirty sections and «Скасувати зміни» restores them", async () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Чохли", image: "" }}
        onSubmit={jest.fn()}
        isPending={false}
        extraDirtySections={[f.sectionAddons]}
        onDiscardExtra={jest.fn()}
      />,
    );

    const bar = document.querySelector('[data-slot="form-actions-bar"]');
    expect(bar).toHaveAttribute("data-variant", "sticky");
    await waitFor(() =>
      expect(bar).toHaveTextContent(dict.canon.unsavedChanges(f.sectionAddons)),
    );

    const name = nameInput();
    await userEvent.type(name, " нові");
    await waitFor(() =>
      expect(bar).toHaveTextContent(
        dict.canon.unsavedChanges(`${f.sectionMain}, ${f.sectionAddons}`),
      ),
    );

    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.discardChanges }),
    );
    await waitFor(() => expect(name).toHaveValue("Чохли"));
  });

  it("a folded SEO section opens by itself when a field in it is invalid", async () => {
    stubCategories();
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm
        id="cat-1"
        defaultValues={{ name: "Чохли", ogImage: "not a url" }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await waitFor(() => expect(nameInput()).toHaveValue("Чохли"));
    await submitForm();

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: dict.canon.collapse }),
      ).toHaveAttribute("aria-expanded", "true"),
    );
    expect(screen.getByLabelText(dict.seoFields.ogImage)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("CategoryForm — OG image upload and library pick (TASK-728)", () => {
  const OG_URL = "http://localhost:3001/uploads/content/og-card.webp";

  const ogField = () =>
    screen.getByLabelText(dict.seoFields.ogImage) as HTMLInputElement;
  const imageField = () =>
    screen.getByLabelText(dict.categoryForm.image) as HTMLInputElement;
  /**
   * The form now has TWO uploaders (tile + OG). The URL input is a direct
   * child of its `ContentImageField`, so its parent scopes the OG one.
   */
  const ogScope = () => within(ogField().parentElement as HTMLElement);

  /** Stub `POST /api/admin/uploads/categories`; collects uploaded filenames. */
  function stubCategoryUpload() {
    const uploaded: string[] = [];
    server.use(
      http.post("*/api/admin/uploads/categories", async ({ request }) => {
        const form = await request.formData();
        const file = form.get("file");
        uploaded.push(file instanceof File ? file.name : String(file));
        return HttpResponse.json({ data: { url: OG_URL, blurDataUrl: null } });
      }),
    );
    return uploaded;
  }

  it("uploads a file into the OG field only — the tile stays empty — and submits it", async () => {
    stubCategories();
    const uploaded = stubCategoryUpload();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "Чохли");
    await userEvent.upload(
      ogScope().getByTestId("single-image-upload-input"),
      new File(["png-bytes"], "og.png", { type: "image/png" }),
    );

    await waitFor(() => expect(uploaded).toEqual(["og.png"]));
    await waitFor(() => expect(ogField()).toHaveValue(OG_URL));
    expect(imageField()).toHaveValue("");
    expect(
      screen.getByAltText(dict.seoFields.ogImageUpload.alt),
    ).toHaveAttribute("src", OG_URL);

    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ ogImage: OG_URL });
    expect(onSubmit.mock.calls[0][0].image).toBeFalsy();
  });

  it("picks the OG image from the library through its own, separately named trigger", async () => {
    stubCategories();
    stubMediaLibrary([
      makeMediaAsset("m1", { alt: "Картка для соцмереж", url: OG_URL }),
    ]);
    const onSubmit = jest.fn();
    renderWithProviders(
      <CategoryForm onSubmit={onSubmit} isPending={false} />,
      { auth: { permissions: MEDIA_PERMISSIONS } },
    );

    // Two pickers in one form: the tile's keeps its plain name, the OG one is
    // named after its field so neither is ambiguous to a screen reader.
    expect(
      screen.getByRole("button", { name: dict.mediaPicker.trigger }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: dict.seoFields.ogImagePickerAria }),
    );
    await userEvent.click(
      await screen.findByRole("button", {
        name: dict.mediaPicker.pickCardAria("Картка для соцмереж"),
      }),
    );
    // Wave 198 (БЛ11): a tile is selected, then the choice is confirmed.
    await userEvent.click(
      screen.getByRole("button", { name: dict.mediaPicker.useSelected }),
    );

    await waitFor(() => expect(ogField()).toHaveValue(OG_URL));
    expect(imageField()).toHaveValue("");

    await userEvent.type(nameInput(), "Чохли");
    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ ogImage: OG_URL });
  });

  it("offers no OG library picker without media keys, but keeps upload and the URL box", () => {
    stubCategories();
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
    );

    expect(
      screen.queryByRole("button", { name: dict.seoFields.ogImagePickerAria }),
    ).not.toBeInTheDocument();
    // The upload goes through the category route — the form's own key — so it
    // is offered to everyone who can open this form.
    expect(
      ogScope().getByRole("button", {
        name: dict.seoFields.ogImageUpload.upload,
      }),
    ).toBeInTheDocument();
    expect(ogField()).toHaveValue("");
  });
});

describe("CategoryForm — uploads land in the media library (TASK-2002)", () => {
  const ogField = () =>
    screen.getByLabelText(dict.seoFields.ogImage) as HTMLInputElement;
  const imageField = () =>
    screen.getByLabelText(dict.categoryForm.image) as HTMLInputElement;
  const scopeOf = (field: HTMLInputElement) =>
    within(field.parentElement as HTMLElement);

  it("media:write — the tile and the OG upload go through POST /admin/media, not the category route", async () => {
    stubCategories();
    const library = stubMediaLibrary([]);
    const categoryRoute: string[] = [];
    server.use(
      http.post("*/api/admin/uploads/categories", () => {
        categoryRoute.push("hit");
        return HttpResponse.json({ data: { url: "x", blurDataUrl: null } });
      }),
    );
    renderWithProviders(
      <CategoryForm onSubmit={jest.fn()} isPending={false} />,
      { auth: { permissions: MEDIA_PERMISSIONS } },
    );

    await userEvent.upload(
      scopeOf(imageField()).getByTestId("single-image-upload-input"),
      new File(["png-bytes"], "tile.png", { type: "image/png" }),
    );
    await waitFor(() => expect(library.uploadedNames).toEqual(["tile.png"]));
    await waitFor(() =>
      expect(imageField()).toHaveValue(makeMediaAsset("up-1").url),
    );

    await userEvent.upload(
      scopeOf(ogField()).getByTestId("single-image-upload-input"),
      new File(["png-bytes"], "og.png", { type: "image/png" }),
    );
    await waitFor(() =>
      expect(library.uploadedNames).toEqual(["tile.png", "og.png"]),
    );
    await waitFor(() =>
      expect(ogField()).toHaveValue(makeMediaAsset("up-2").url),
    );
    expect(categoryRoute).toEqual([]);
  });
});

describe("CategoryForm — icon field (TASK-1956)", () => {
  const ic = dict.categoryForm.icon;
  /** The trigger is named by its label, «Іконка». */
  const iconTrigger = () => screen.getByRole("button", { name: ic.label });
  const preview = () =>
    document.querySelector<HTMLElement>(
      '[data-slot="category-icon-preview"]',
    ) as HTMLElement;

  function stubIconTree() {
    // Not fresh literals at the call — the extra `icon` passes the row type.
    const rows = [
      { ...makeCategoryRow(UUID_A, "Чохли"), icon: "cases" },
      { ...makeCategoryRow(UUID_B, "Кабелі"), icon: null },
    ];
    stubCategories(rows);
  }

  it("CREATE: a root without an icon gets the soft hint, saves anyway, and the pick is submitted", async () => {
    stubIconTree();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "Зарядні пристрої");
    expect(iconTrigger()).toHaveTextContent(ic.placeholder);
    expect(screen.getByText(ic.rootHint)).toBeInTheDocument();
    expect(iconTrigger()).toHaveAccessibleDescription(ic.rootHint);

    await userEvent.click(iconTrigger());
    // Another root already uses «Чохол» — a hint, not a block.
    expect(
      await screen.findByRole("radio", { name: `Чохол — ${ic.used}` }),
    ).toBeEnabled();
    await userEvent.click(screen.getByRole("radio", { name: "Зарядка" }));

    expect(iconTrigger()).toHaveTextContent("Зарядка");
    expect(screen.queryByText(ic.rootHint)).not.toBeInTheDocument();
    // The live preview follows the form before saving: the new category is
    // appended to the roots with its typed name and picked icon.
    const [current] = within(preview()).getAllByText("Зарядні пристрої");
    expect(
      current.closest("li")?.querySelector("use")?.getAttribute("href"),
    ).toBe("/icons/categories.svg#cat-chargers");
    expect(within(preview()).getByText("Чохли")).toBeInTheDocument();

    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ icon: "chargers" });
  });

  it("CREATE: an icon-less root still submits (the requirement is soft)", async () => {
    stubIconTree();
    const onSubmit = jest.fn();
    renderWithProviders(<CategoryForm onSubmit={onSubmit} isPending={false} />);

    await userEvent.type(nameInput(), "Без іконки");
    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ icon: "" });
  });

  it("EDIT: seeds the icon from defaultValues and takes a new pick", async () => {
    stubIconTree();
    renderWithProviders(
      <CategoryForm
        id="cat-9"
        defaultValues={{ name: "Кабелі", icon: "cables" }}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );

    await waitFor(() => expect(iconTrigger()).toHaveTextContent("Кабель"));
    await userEvent.click(iconTrigger());
    await userEvent.click(
      await screen.findByRole("radio", { name: "Павербанк" }),
    );
    expect(iconTrigger()).toHaveTextContent("Павербанк");
    expect(
      screen.getByRole("button", { name: /Зберегти категорію/ }),
    ).toBeEnabled();
  });
});
