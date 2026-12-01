import { http, HttpResponse } from "msw";
import { renderWithProviders, screen } from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import type { CategoryEntity } from "@/entities/category";
import { CategoryNav } from "./category-nav";

/** Build a root category with sensible defaults; override per-test. */
function makeCategory(overrides: Partial<CategoryEntity> = {}): CategoryEntity {
  return {
    id: "cat-1",
    name: "Чохли",
    slug: "cases",
    icon: "cases",
    description: null,
    image: null,
    parentId: null,
    isActive: true,
    sortOrder: 0,
    metaTitle: null,
    metaDescription: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function setupHandlers(categories: CategoryEntity[] | "error") {
  server.use(
    http.get("*/api/categories", () =>
      categories === "error"
        ? HttpResponse.json(
            { error: "Internal", message: "boom", statusCode: 500 },
            { status: 500 },
          )
        : HttpResponse.json({ data: categories }),
    ),
  );
}

/** Any <img> on the page — the home tiles must draw none (TASK-2391). */
function tileImg(): HTMLImageElement | null {
  return document.querySelector("img");
}

/**
 * A real, allowlisted category photo (the store-api uploads host the seed writes
 * into `Category.image`, TASK-365) — so a tile that drew it would really render
 * an <img> here, and the "no <img>" assertions are not vacuous.
 */
const TILE_IMAGE =
  "http://localhost:3001/uploads/products/seed-0f1e2d3c4b5a6978.webp";

describe("CategoryNav — tile icons (TASK-1956/TASK-2391)", () => {
  it("renders the icon (no <img>) when image is null", async () => {
    setupHandlers([makeCategory()]);
    renderWithProviders(<CategoryNav />);

    expect(await screen.findByRole("link", { name: /Чохли/ })).toHaveAttribute(
      "href",
      "/categories/cases",
    );
    expect(tileImg()).not.toBeInTheDocument();
  });

  // TASK-1956: the fallback is `Category.icon` from the sprite on a neutral
  // pad — no keyword guessing, no colour tint; null/unknown → the folder.
  it("draws Category.icon on a neutral pad, the folder when it is unset or unknown", async () => {
    setupHandlers([
      makeCategory(),
      makeCategory({ id: "cat-2", name: "Кабелі", slug: "cables", icon: null }),
      makeCategory({
        id: "cat-3",
        name: "Ракети",
        slug: "rockets",
        icon: "rocket" as CategoryEntity["icon"],
      }),
    ]);
    renderWithProviders(<CategoryNav />);

    const href = (name: RegExp) =>
      screen.getByRole("link", { name }).querySelector("use");
    await screen.findByRole("link", { name: /Чохли/ });
    expect(href(/Чохли/)).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-cases",
    );
    expect(href(/Кабелі/)).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-folder",
    );
    expect(href(/Ракети/)).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-folder",
    );
    const pad = href(/Чохли/)?.closest("svg")?.parentElement;
    expect(pad).toHaveClass("bg-muted", "text-foreground");
    expect(pad?.className).not.toMatch(/text-(primary|warning|success)/);
  });

  // TASK-2391 (owner decision 2026-11-04, Д3): the home showcase always shows
  // the icon — a category photo stays in the mega-menu and on /categories.
  it("draws the icon, not the photo, for a category that has an image", async () => {
    setupHandlers([
      makeCategory({ image: TILE_IMAGE }),
      makeCategory({
        id: "cat-2",
        name: "Кабелі",
        slug: "cables",
        icon: null,
        image: TILE_IMAGE,
      }),
    ]);
    renderWithProviders(<CategoryNav />);

    await screen.findByRole("link", { name: /Чохли/ });
    expect(tileImg()).not.toBeInTheDocument();
    const use = (name: RegExp) =>
      screen.getByRole("link", { name }).querySelector("use");
    expect(use(/Чохли/)).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-cases",
    );
    expect(use(/Кабелі/)).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-folder",
    );
    expect(use(/Чохли/)?.closest("svg")?.parentElement).toHaveClass(
      "bg-muted",
      "text-foreground",
    );
  });

  it("shows the error state when the request fails", async () => {
    setupHandlers("error");
    renderWithProviders(<CategoryNav />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      dict.catalog.categoriesError,
    );
  });

  it("shows the empty state when there are no categories", async () => {
    setupHandlers([]);
    renderWithProviders(<CategoryNav />);

    expect(
      await screen.findByText(dict.catalog.noCategories),
    ).toBeInTheDocument();
  });
});
