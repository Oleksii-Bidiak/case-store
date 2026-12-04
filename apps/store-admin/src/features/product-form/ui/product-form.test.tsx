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
import { PERM } from "@/entities/permission";
import {
  MEDIA_PERMISSIONS,
  makeMediaAsset,
  stubMediaLibrary,
} from "@/features/media-picker/model/media-picker.fixture";
import { ProductForm } from "./product-form";
import {
  productFormValuesToDto,
  type ProductFormInput,
  type ProductFormValues,
} from "../model/product-schema";

const CATEGORY_UUID = "11111111-1111-4111-8111-111111111111";
const CATEGORY_UUID_B = "22222222-2222-4222-8222-222222222222";
const GROUP_UUID = "33333333-3333-4333-8333-333333333333";
const GROUP_UUID_B = "44444444-4444-4444-8444-444444444444";

interface TreeNodeStub {
  id: string;
  name: string;
  slug: string;
  description: null;
  image: null;
  isActive: boolean;
  sortOrder: number;
  children: TreeNodeStub[];
}

/** Build an admin-tree category node (TASK-236). Leaf nodes have no children. */
function makeTreeNode(
  id: string,
  name: string,
  children: TreeNodeStub[] = [],
): TreeNodeStub {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    description: null,
    image: null,
    isActive: true,
    sortOrder: 0,
    children,
  };
}

/**
 * Stub the two queries the form fires on mount. Empty arrays are sufficient for
 * the slug-preview tests — none of them assert against the category/group lists.
 * The category picker now reads the admin category TREE (TASK-236).
 */
function stubFormQueries() {
  server.use(
    http.get("*/api/categories/admin/tree", () =>
      HttpResponse.json({ data: [] }),
    ),
    http.get("*/api/product-groups", () => HttpResponse.json({ data: [] })),
    http.get("*/api/brands/admin/list", () =>
      HttpResponse.json({
        data: [],
        meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
      }),
    ),
  );
}

// The form has no default label: each screen names its own action (TASK-729).
const SUBMIT = dict.products.createSubmit;

const nameField = () => screen.getByLabelText(dict.productForm.name);
const slugField = () => screen.getByLabelText(dict.productForm.slug);
const preview = () => screen.queryByTestId("slug-preview");

const noop = () => {};

/**
 * Wave 198: the SEO block is folded to a summary on an EDIT form (Ф1). Open
 * it the way the operator does; a create form starts open, so this no-ops.
 */
async function expandSeo() {
  const toggle = screen.queryByRole("button", { name: dict.canon.expand });
  if (toggle) await userEvent.click(toggle);
}

beforeEach(() => {
  stubFormQueries();
});

describe("ProductForm — live slug preview (TASK-136)", () => {
  it("CREATE: shows the derived slug when a name is typed and slug is blank", async () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    await userEvent.type(nameField(), "iPhone 15 Pro Max");

    await waitFor(() => expect(preview()).toBeInTheDocument());
    expect(preview()).toHaveTextContent("iphone-15-pro-max");
  });

  it("CREATE: hides the preview once a manual slug is entered", async () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    await userEvent.type(nameField(), "iPhone 15 Pro Max");
    await waitFor(() => expect(preview()).toBeInTheDocument());

    await userEvent.type(slugField(), "custom-slug");

    await waitFor(() => expect(preview()).not.toBeInTheDocument());
  });

  it("CREATE: renders no preview while the name is empty", () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    expect(preview()).not.toBeInTheDocument();
  });

  it("EDIT: shows no preview on mount when the slug is pre-populated", async () => {
    const defaultValues: Partial<ProductFormInput> = {
      name: "Existing",
      slug: "existing-slug",
      price: "99",
      stock: "10",
      categoryId: CATEGORY_UUID,
    };
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={defaultValues}
        onSubmit={noop}
        isPending={false}
      />,
    );

    await waitFor(() => expect(slugField()).toHaveValue("existing-slug"));
    expect(preview()).not.toBeInTheDocument();
  });

  it("EDIT: re-derives the preview when the slug field is cleared", async () => {
    const defaultValues: Partial<ProductFormInput> = {
      name: "Existing",
      slug: "existing-slug",
      price: "99",
      stock: "10",
      categoryId: CATEGORY_UUID,
    };
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={defaultValues}
        onSubmit={noop}
        isPending={false}
      />,
    );

    await waitFor(() => expect(slugField()).toHaveValue("existing-slug"));

    await userEvent.clear(slugField());

    await waitFor(() => expect(preview()).toBeInTheDocument());
    expect(preview()).toHaveTextContent("existing");
  });
});

describe("ProductForm — category/group survive late-loading options (TASK-232)", () => {
  function makeGroupRow(id: string, name: string) {
    return { id, name, isActive: true, axes: [], positionCount: 0 };
  }

  /** Stub both option queries with delayed responses. On a cold cache the edit
   *  form always mounts (and gets its `values` seed applied) before the
   *  category/group lists arrive.
   *
   *  This reproduced the TASK-201/232 sequence, where the seeded id had no
   *  matching <option> in Radix's hidden native bubble <select>, coerced to "",
   *  and bounced "" back through `onValueChange`. TASK-423 replaced those Selects
   *  with comboboxes, so that particular bounce cannot happen any more — but the
   *  underlying hazard is UNCHANGED and these cases still guard it: the visible
   *  text is a LABEL for an id whose label is not known until the options land,
   *  so the picker must re-seed itself when they do and must not lose the
   *  selection on the way (forms.md rule 1b, with the async source being the
   *  option list). */
  function stubOptionQueriesDelayed(ms = 75) {
    server.use(
      http.get("*/api/categories/admin/tree", async () => {
        await delay(ms);
        // Two root-level LEAF categories — both selectable (TASK-236).
        return HttpResponse.json({
          data: [
            makeTreeNode(CATEGORY_UUID, "Category A"),
            makeTreeNode(CATEGORY_UUID_B, "Category B"),
          ],
        });
      }),
      http.get("*/api/product-groups", async () => {
        await delay(ms);
        return HttpResponse.json({
          data: [
            makeGroupRow(GROUP_UUID, "Group A"),
            makeGroupRow(GROUP_UUID_B, "Group B"),
          ],
        });
      }),
      http.get("*/api/brands/admin/list", async () => {
        await delay(ms);
        return HttpResponse.json({
          data: [],
          meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
        });
      }),
    );
  }

  /** Valid edit-mode seed — categoryId and groupId are set before options load. */
  const editValues: Partial<ProductFormInput> = {
    name: "Existing",
    slug: "existing-slug",
    price: "99",
    stock: "10",
    categoryId: CATEGORY_UUID,
    groupId: GROUP_UUID,
  };

  const categoryBox = () => screen.getByLabelText(dict.productForm.category);
  const groupBox = () => screen.getByLabelText(dict.productForm.group);

  /** Open the combobox and pick a named option (click path, not keyboard). */
  async function selectOption(box: HTMLElement, name: string) {
    await userEvent.click(box);
    await userEvent.click(await screen.findByRole("option", { name }));
  }

  async function submitForm() {
    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));
  }

  it("EDIT: category and group seeded before the options load survive through submit", async () => {
    stubOptionQueriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    // Options arrive AFTER the form is seeded; both pickers must show the
    // current selection once they do, without the user touching the fields.
    await waitFor(() => expect(categoryBox()).toHaveValue("Category A"));
    await waitFor(() => expect(groupBox()).toHaveValue("Group A"));

    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        categoryId: CATEGORY_UUID,
        groupId: GROUP_UUID,
      }),
      expect.anything(),
    );
  });

  it("EDIT: changing category and group after the options load late still sticks", async () => {
    stubOptionQueriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await waitFor(() => expect(categoryBox()).toHaveValue("Category A"));
    await waitFor(() => expect(groupBox()).toHaveValue("Group A"));

    await selectOption(categoryBox(), "Category B");
    await selectOption(groupBox(), "Group B");
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        categoryId: CATEGORY_UUID_B,
        groupId: GROUP_UUID_B,
      }),
      expect.anything(),
    );
  });

  it("EDIT: explicitly choosing «Без групи» still clears the group", async () => {
    stubOptionQueriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await waitFor(() => expect(groupBox()).toHaveValue("Group A"));

    await selectOption(groupBox(), dict.productForm.groupNone);
    await submitForm();

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: "" }),
      expect.anything(),
    );
  });

  // ─── the combobox itself (TASK-423) ──────────────────────────────────────────

  it("narrows the option list as the operator types", async () => {
    stubOptionQueriesDelayed();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={jest.fn()}
        isPending={false}
      />,
    );
    await waitFor(() => expect(categoryBox()).toHaveValue("Category A"));

    await userEvent.click(categoryBox());
    // Opening on the current selection shows the WHOLE list — an operator who
    // opened the picker to change their mind must not be handed one entry.
    expect(
      await screen.findByRole("option", { name: "Category B" }),
    ).toBeInTheDocument();

    await userEvent.clear(categoryBox());
    await userEvent.type(categoryBox(), "ry B");

    expect(
      screen.getByRole("option", { name: "Category B" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Category A" }),
    ).not.toBeInTheDocument();
  });

  /**
   * A combobox can be left showing text that matches nothing while the form still
   * holds the previous id — a lie on screen about what will be saved. Leaving the
   * field has to put the truth back.
   */
  it("restores the selected label when the operator leaves half-typed text behind", async () => {
    stubOptionQueriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );
    await waitFor(() => expect(categoryBox()).toHaveValue("Category A"));

    await userEvent.clear(categoryBox());
    await userEvent.type(categoryBox(), "zzz no such category");
    await userEvent.tab();

    expect(categoryBox()).toHaveValue("Category A");

    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: CATEGORY_UUID }),
      expect.anything(),
    );
  });

  it("is a WAI-ARIA combobox, operable from the keyboard alone", async () => {
    stubOptionQueriesDelayed();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={editValues}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );
    await waitFor(() => expect(categoryBox()).toHaveValue("Category A"));

    categoryBox().focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    expect(categoryBox()).toHaveValue("Category B");
    await submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: CATEGORY_UUID_B }),
      expect.anything(),
    );
  });
});

describe("productFormValuesToDto — SEO meta mapping (TASK-241)", () => {
  const baseValues: ProductFormValues = {
    name: "Clear Case",
    slug: "",
    description: "",
    price: 29.99,
    compareAtPrice: undefined,
    sku: "",
    stock: 0,
    categoryId: CATEGORY_UUID,
    groupId: "",
    brandId: "",
    positionOrder: 0,
    attributes: [],
    metaTitle: "",
    metaDescription: "",
  };

  it("CREATE: blank meta fields → undefined (omitted, not empty string)", () => {
    const dto = productFormValuesToDto(baseValues);
    expect(dto.metaTitle).toBeUndefined();
    expect(dto.metaDescription).toBeUndefined();
  });

  // TASK-2704: a sale no longer moves the product's version, so the stock is
  // sent only when the operator changed it, with the stock the form loaded.
  it("CREATE: always sends the stock, never an expectedStock", () => {
    const dto = productFormValuesToDto({ ...baseValues, stock: 5 });
    expect(dto.stock).toBe(5);
    expect(dto).not.toHaveProperty("expectedStock");
  });

  it("UPDATE without an expectedStock: the stock is left out entirely", () => {
    const dto = productFormValuesToDto(baseValues, { isUpdate: true });
    expect(dto).not.toHaveProperty("stock");
    expect(dto).not.toHaveProperty("expectedStock");
  });

  it("UPDATE with an expectedStock: the stock and the stock it was loaded as", () => {
    const dto = productFormValuesToDto(
      { ...baseValues, stock: 7 },
      { isUpdate: true, expectedStock: 10 },
    );
    expect(dto).toMatchObject({ stock: 7, expectedStock: 10 });
  });

  it("UPDATE: blank meta fields → null (explicit clear back to auto-derived, TASK-245)", () => {
    const dto = productFormValuesToDto(baseValues, { isUpdate: true });
    expect(dto.metaTitle).toBeNull();
    expect(dto.metaDescription).toBeNull();
  });

  it("passes provided meta values through, trimmed (create)", () => {
    const dto = productFormValuesToDto({
      ...baseValues,
      metaTitle: "  SEO Title  ",
      metaDescription: "  SEO description  ",
    });
    expect(dto.metaTitle).toBe("SEO Title");
    expect(dto.metaDescription).toBe("SEO description");
  });

  it("passes provided meta values through, trimmed (update)", () => {
    const dto = productFormValuesToDto(
      {
        ...baseValues,
        metaTitle: "  SEO Title  ",
        metaDescription: "  SEO description  ",
      },
      { isUpdate: true },
    );
    expect(dto.metaTitle).toBe("SEO Title");
    expect(dto.metaDescription).toBe("SEO description");
  });

  // TASK-437 — tags and the OG override. A list clears by being EMPTY (no null
  // form), so the same array is right for both verbs; `ogImage` follows the meta
  // fields' undefined-on-create / null-on-update rule.
  it("splits the comma-separated tag field and de-duplicates it", () => {
    const dto = productFormValuesToDto({
      ...baseValues,
      keywords: "magsafe, чохол ,  MagSafe",
    });
    expect(dto.keywords).toEqual(["magsafe", "чохол"]);
  });

  it("sends an empty tag list for a blank field, on both verbs", () => {
    expect(productFormValuesToDto(baseValues).keywords).toEqual([]);
    expect(
      productFormValuesToDto(baseValues, { isUpdate: true }).keywords,
    ).toEqual([]);
  });

  it("maps a blank ogImage to undefined on CREATE and null on UPDATE", () => {
    expect(productFormValuesToDto(baseValues).ogImage).toBeUndefined();
    expect(
      productFormValuesToDto(baseValues, { isUpdate: true }).ogImage,
    ).toBeNull();
  });

  it("passes a provided ogImage through, trimmed", () => {
    const dto = productFormValuesToDto({
      ...baseValues,
      ogImage: "  https://cdn.example.com/og/case.jpg  ",
    });
    expect(dto.ogImage).toBe("https://cdn.example.com/og/case.jpg");
  });
});

describe("ProductForm — SEO meta fields (TASK-241)", () => {
  const validDefaults: Partial<ProductFormInput> = {
    name: "Clear Case",
    slug: "clear-case",
    price: "29.99",
    stock: "5",
    categoryId: CATEGORY_UUID,
  };

  const metaTitleField = () =>
    screen.getByLabelText(dict.productForm.metaTitle);
  const metaDescriptionField = () =>
    screen.getByLabelText(dict.productForm.metaDescription);

  it("renders the meta title/description fields with their plain-UA hints", () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    expect(metaTitleField()).toBeInTheDocument();
    expect(metaDescriptionField()).toBeInTheDocument();
    expect(
      screen.getByText(dict.productForm.metaTitleHint),
    ).toBeInTheDocument();
    expect(
      screen.getByText(dict.productForm.metaDescriptionHint),
    ).toBeInTheDocument();
  });

  it("submits typed meta title and description", async () => {
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={validDefaults}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );
    await expandSeo();

    await userEvent.type(metaTitleField(), "Best Clear Case");
    await userEvent.type(metaDescriptionField(), "Shop the best clear case");
    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        metaTitle: "Best Clear Case",
        metaDescription: "Shop the best clear case",
      }),
      expect.anything(),
    );
    // Typing through the full RHF form + live SERP preview re-renders is slow in jsdom.
  }, 15000);

  it("EDIT: seeds the meta fields from defaultValues", async () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={{
          ...validDefaults,
          metaTitle: "Seeded Title",
          metaDescription: "Seeded description",
        }}
        onSubmit={noop}
        isPending={false}
      />,
    );
    await expandSeo();

    await waitFor(() => expect(metaTitleField()).toHaveValue("Seeded Title"));
    expect(metaDescriptionField()).toHaveValue("Seeded description");
  });

  // TASK-437 — the tag hint has one job beyond labelling the field: telling the
  // operator that this is NOT the Google keywords tag. If that sentence ever
  // disappears, the field starts promising ranking it does not deliver.
  it("renders the tag and OG fields, and says the tags are not a Google meta tag", () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    expect(screen.getByLabelText(dict.seoFields.keywords)).toBeInTheDocument();
    expect(screen.getByLabelText(dict.seoFields.ogImage)).toBeInTheDocument();
    expect(screen.getByText(dict.seoFields.keywordsHint)).toBeInTheDocument();
    expect(screen.getByText(dict.seoFields.ogImageHint)).toBeInTheDocument();
  });

  it("EDIT: seeds the tag field as a comma-separated list", async () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={{ ...validDefaults, keywords: "magsafe, чохол" }}
        onSubmit={noop}
        isPending={false}
      />,
    );
    await expandSeo();

    await waitFor(() =>
      expect(screen.getByLabelText(dict.seoFields.keywords)).toHaveValue(
        "magsafe, чохол",
      ),
    );
  });

  it("refuses an ogImage that is not a URL without calling onSubmit", async () => {
    const onSubmit = jest.fn();
    // TASK-2477: nothing can be typed any more — a stored value is the only
    // way a non-URL reaches the field.
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={{ ...validDefaults, ogImage: "og-card.jpg" }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );
    await expandSeo();

    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));

    expect(
      await screen.findByText(dict.seoFields.errors.ogImageUrl),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  }, 15000);
});

describe("ProductForm — stock hint & breakdown (TASK-253 / TASK-254)", () => {
  const validDefaults: Partial<ProductFormInput> = {
    name: "Clear Case",
    slug: "clear-case",
    price: "29.99",
    stock: "5",
    categoryId: CATEGORY_UUID,
  };

  it("always renders the static «Вільний залишок» hint", () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    expect(screen.getByText(dict.productForm.stockHint)).toBeInTheDocument();
  });

  it("renders the dynamic breakdown line when stockInfo is passed (edit mode)", () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={validDefaults}
        onSubmit={noop}
        isPending={false}
        stockInfo={{ reservedQty: 4, physicalQty: 9 }}
      />,
    );

    expect(
      screen.getByText(dict.productForm.stockBreakdownHint(9, 4)),
    ).toBeInTheDocument();
  });

  it("omits the breakdown line when stockInfo is absent (create mode)", () => {
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    // The breakdown text (with any numbers) must not appear without stockInfo.
    expect(screen.queryByText(/^Резерв \d/)).not.toBeInTheDocument();
  });
});

describe("ProductForm — SERP snippet preview (TASK-268)", () => {
  const validDefaults: Partial<ProductFormInput> = {
    name: "Clear Case",
    slug: "clear-case",
    price: "29.99",
    stock: "5",
    categoryId: CATEGORY_UUID,
  };

  const previewTitle = () => screen.getByTestId("seo-snippet-title");
  const previewHint = () => screen.getByTestId("seo-snippet-hint");
  const titleCounter = () => screen.getByTestId("seo-snippet-title-counter");
  const metaTitleField = () =>
    screen.getByLabelText(dict.productForm.metaTitle);

  it("renders the preview and derives the branded title from the name when meta is blank", async () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={validDefaults}
        onSubmit={noop}
        isPending={false}
      />,
    );
    await expandSeo();

    await waitFor(() =>
      expect(previewTitle()).toHaveTextContent("Clear Case | CaseStore"),
    );
    expect(previewHint()).toHaveTextContent(dict.seoSnippetPreview.hintDerived);
  });

  it("live-updates the preview to the typed meta title and its counter", async () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={validDefaults}
        onSubmit={noop}
        isPending={false}
      />,
    );
    await expandSeo();

    await userEvent.type(metaTitleField(), "Best Clear Case");

    await waitFor(() =>
      expect(previewTitle()).toHaveTextContent("Best Clear Case"),
    );
    // Own title used verbatim (no brand suffix) → tier "own".
    expect(previewTitle()).not.toHaveTextContent("| CaseStore");
    expect(previewHint()).toHaveTextContent(dict.seoSnippetPreview.hintOwn);
    expect(titleCounter()).toHaveTextContent("15/60");
    // Typing through the full RHF form + live SERP preview re-renders is slow in jsdom.
  }, 15000);

  it("falls back through the tier chain when the typed meta title is cleared", async () => {
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={{ ...validDefaults, metaTitle: "Typed Title" }}
        onSubmit={noop}
        isPending={false}
      />,
    );
    await expandSeo();

    await waitFor(() =>
      expect(previewTitle()).toHaveTextContent("Typed Title"),
    );

    await userEvent.clear(metaTitleField());

    await waitFor(() =>
      expect(previewTitle()).toHaveTextContent("Clear Case | CaseStore"),
    );
  });
});

describe("ProductForm — leaf-only category picker (TASK-236)", () => {
  const ROOT_UUID = "55555555-5555-4555-8555-555555555555";
  const CHILD_UUID = "66666666-6666-4666-8666-666666666666";
  const STANDALONE_UUID = "77777777-7777-4777-8777-777777777777";

  /** Root "Cases" has a child "iPhone Cases"; "Chargers" is a standalone leaf. */
  function stubAdminTree() {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({
          data: [
            makeTreeNode(ROOT_UUID, "Cases", [
              makeTreeNode(CHILD_UUID, "iPhone Cases"),
            ]),
            makeTreeNode(STANDALONE_UUID, "Chargers"),
          ],
        }),
      ),
      http.get("*/api/product-groups", () => HttpResponse.json({ data: [] })),
      http.get("*/api/brands/admin/list", () =>
        HttpResponse.json({
          data: [],
          meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
        }),
      ),
    );
  }

  const categoryTrigger = () =>
    screen.getByLabelText(dict.productForm.category);

  it("offers leaf categories (incl. a standalone root) but NOT a branch category", async () => {
    stubAdminTree();
    renderWithProviders(
      <ProductForm onSubmit={noop} isPending={false} submitLabel={SUBMIT} />,
    );

    await userEvent.click(categoryTrigger());

    // The leaf child is selectable — indented by padding, no «— » prefix.
    expect(
      await screen.findByRole("option", { name: "iPhone Cases" }),
    ).not.toHaveAttribute("aria-disabled");
    // A standalone root with no children is itself a leaf → selectable.
    expect(
      screen.getByRole("option", { name: "Chargers" }),
    ).toBeInTheDocument();
    // The branch category "Cases" (has children) is a heading, not a choice.
    expect(screen.getByRole("option", { name: "Cases" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("writes the chosen leaf category id on submit", async () => {
    stubAdminTree();
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={{
          name: "Clear Case",
          slug: "clear-case",
          price: "29.99",
          stock: "5",
        }}
        onSubmit={onSubmit}
        isPending={false}
      />,
    );

    await userEvent.click(categoryTrigger());
    await userEvent.click(
      await screen.findByRole("option", { name: "iPhone Cases" }),
    );
    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: CHILD_UUID }),
      expect.anything(),
    );
  });
});

describe("ProductForm — OG image upload and library pick (TASK-728)", () => {
  const noopSubmit = () => {};
  const SUBMIT = dict.common.saveChanges;
  const validDefaults: Partial<ProductFormInput> = {
    name: "Clear Case",
    slug: "clear-case",
    price: "29.99",
    stock: "5",
    categoryId: CATEGORY_UUID,
  };

  // TASK-2477: no link box — the field is a group, its value its preview.
  const ogScope = () =>
    within(screen.getByRole("group", { name: dict.seoFields.ogImage }));
  const ogValue = () =>
    ogScope()
      .queryByAltText(dict.seoFields.ogImageUpload.alt)
      ?.getAttribute("src") ?? "";
  const ogPicker = () =>
    screen.queryByRole("button", { name: dict.seoFields.ogImagePickerAria });

  it("uploads a file into the media library and writes its URL into the OG field (media:write)", async () => {
    const library = stubMediaLibrary([]);
    const onSubmit = jest.fn();
    renderWithProviders(
      <ProductForm
        defaultValues={validDefaults}
        onSubmit={onSubmit}
        isPending={false}
        submitLabel={SUBMIT}
      />,
      { auth: { permissions: [PERM.mediaWrite] } },
    );
    await expandSeo();

    await userEvent.upload(
      ogScope().getByTestId("single-image-upload-input"),
      new File(["png-bytes"], "og.png", { type: "image/png" }),
    );

    // No product-specific route: the file goes through `POST /admin/media`, so
    // the asset is in the library for the next product too.
    await waitFor(() => expect(library.uploadedNames).toEqual(["og.png"]));
    const stored = makeMediaAsset("up-1").url;
    await waitFor(() => expect(ogValue()).toBe(stored));

    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ ogImage: stored });
  });

  it("EDIT: a picked OG image survives a background refetch of the product", async () => {
    const OG_URL = "http://localhost:3001/uploads/media/og-card.webp";
    stubMediaLibrary([
      makeMediaAsset("m1", { alt: "Картка для соцмереж", url: OG_URL }),
    ]);
    const { rerender } = renderWithProviders(
      <ProductForm
        id="p1"
        defaultValues={{ ...validDefaults, ogImage: "" }}
        onSubmit={noopSubmit}
        isPending={false}
        submitLabel={SUBMIT}
      />,
      { auth: { permissions: MEDIA_PERMISSIONS } },
    );
    await expandSeo();

    await userEvent.click(ogPicker() as HTMLElement);
    await userEvent.click(
      await screen.findByRole("button", {
        name: dict.mediaPicker.pickCardAria("Картка для соцмереж"),
      }),
    );
    // Wave 198 (БЛ11): a tile is selected, then the choice is confirmed.
    await userEvent.click(
      screen.getByRole("button", { name: dict.mediaPicker.useSelected }),
    );
    await waitFor(() => expect(ogValue()).toBe(OG_URL));

    // A refetch hands the form a NEW object with the server's (still empty)
    // value. `setValue(…, { shouldDirty })` is what lets `keepDirtyValues`
    // protect the pick — without it the field would silently snap back.
    rerender(
      <ProductForm
        id="p1"
        defaultValues={{ ...validDefaults, ogImage: "" }}
        onSubmit={noopSubmit}
        isPending={false}
        submitLabel={SUBMIT}
      />,
    );
    await waitFor(() => expect(ogValue()).toBe(OG_URL));
  });

  it("media:read only — offers the library, not the upload", () => {
    renderWithProviders(
      <ProductForm
        onSubmit={noopSubmit}
        isPending={false}
        submitLabel={SUBMIT}
      />,
      { auth: { permissions: [PERM.mediaRead] } },
    );

    expect(ogPicker()).toBeInTheDocument();
    expect(
      ogScope().queryByRole("button", {
        name: dict.seoFields.ogImageUpload.upload,
      }),
    ).not.toBeInTheDocument();
    expect(
      ogScope().queryByTestId("single-image-upload-input"),
    ).not.toBeInTheDocument();
  });

  it("no media keys — neither upload nor library; the image is shown read-only", async () => {
    const OG_URL = "http://localhost:3001/uploads/media/og-card.webp";
    renderWithProviders(
      <ProductForm
        defaultValues={{ ogImage: OG_URL }}
        onSubmit={noopSubmit}
        isPending={false}
        submitLabel={SUBMIT}
      />,
    );
    await expandSeo();

    expect(ogPicker()).not.toBeInTheDocument();
    expect(
      ogScope().queryByRole("button", {
        name: dict.seoFields.ogImageUpload.upload,
      }),
    ).not.toBeInTheDocument();

    expect(ogScope().queryByRole("textbox")).not.toBeInTheDocument();
    expect(ogScope().queryByRole("button")).not.toBeInTheDocument();
    expect(ogValue()).toBe(OG_URL);
    expect(
      ogScope().getByText(dict.mediaPicker.fieldNoAccess),
    ).toBeInTheDocument();
  });
});

describe("ProductForm — sections, dots and the one sticky bar (TASK-1050)", () => {
  const EDIT: Partial<ProductFormInput> = {
    name: "Clear Case",
    slug: "clear-case",
    price: "749",
    compareAtPrice: "999",
    stock: "5",
    categoryId: CATEGORY_UUID,
  };

  const renderEdit = (props: Partial<Parameters<typeof ProductForm>[0]> = {}) =>
    renderWithProviders(
      <ProductForm
        submitLabel={SUBMIT}
        defaultValues={EDIT}
        onSubmit={noop}
        isPending={false}
        {...props}
      />,
    );

  it("lists the sections with a state dot each", async () => {
    renderEdit({ missingSections: ["price"] });
    const nav = screen.getByRole("navigation", {
      name: dict.productForm.sectionsNav,
    });
    expect(
      within(nav).getByRole("link", {
        name: new RegExp(dict.productForm.sectionMain),
      }),
    ).toHaveTextContent(dict.productForm.statusDone);
    expect(
      within(nav).getByRole("link", {
        name: new RegExp(dict.productForm.sectionPrice),
      }),
    ).toHaveTextContent(dict.productForm.statusMissing);
  });

  it("names the edited sections in the bar, marks them dirty, and discards", async () => {
    renderEdit({
      externalDirty: { specs: true },
      renderSpecsSection: () => null,
    });
    const name = nameField();
    await waitFor(() => expect(name).toHaveValue("Clear Case"));

    await userEvent.type(name, " X");

    expect(
      await screen.findByText(
        dict.canon.unsavedChanges(
          [dict.productForm.sectionMain, dict.productForm.sectionSpecs].join(
            ", ",
          ),
        ),
      ),
    ).toBeInTheDocument();
    const nav = screen.getByRole("navigation", {
      name: dict.productForm.sectionsNav,
    });
    expect(
      within(nav).getByRole("link", {
        name: new RegExp(dict.productForm.sectionMain),
      }),
    ).toHaveTextContent(dict.productForm.statusDirty);

    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.discardChanges }),
    );
    await waitFor(() => expect(nameField()).toHaveValue("Clear Case"));
  });

  it("tells the page which form sections changed, and is pristine once they are saved", async () => {
    const onSubmit = jest.fn().mockResolvedValue({ mainSaved: true });
    renderEdit({ onSubmit });
    await waitFor(() => expect(nameField()).toHaveValue("Clear Case"));

    await userEvent.type(nameField(), " X");
    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][1]).toEqual({
      mainDirty: true,
      mainSections: [dict.productForm.sectionMain],
      setError: expect.any(Function),
      // Create-mode form here: no lock, so no token to carry.
      expectedUpdatedAt: "",
      onSaveError: expect.any(Function),
      // TASK-2704: the stock was not edited — no base to send.
      expectedStock: undefined,
      rebaseStock: expect.any(Function),
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: dict.canon.discardChanges }),
      ).toBeNull(),
    );
    expect(nameField()).toHaveValue("Clear Case X");
  });

  it("states the discount the old price gives", () => {
    renderEdit();
    expect(
      screen.getByText(dict.productForm.compareAtHint(25)),
    ).toBeInTheDocument();
  });

  it("folds SEO to a one-line summary on an edit form", () => {
    renderEdit();
    expect(screen.queryByLabelText(dict.productForm.metaTitle)).toBeNull();
    expect(
      screen.getByText(
        [
          dict.productForm.seoSummaryMeta(false),
          dict.productForm.seoSummaryOg(false),
          dict.productForm.seoSummaryTags(0),
        ].join(", "),
      ),
    ).toBeInTheDocument();
  });

  it("opens the SEO block by itself when a field in it is invalid", async () => {
    const onSubmit = jest.fn();
    renderEdit({ onSubmit, defaultValues: { ...EDIT, ogImage: "not a url" } });
    await waitFor(() => expect(nameField()).toHaveValue("Clear Case"));

    await userEvent.click(screen.getByRole("button", { name: SUBMIT }));

    expect(
      await screen.findByLabelText(dict.productForm.metaTitle),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
