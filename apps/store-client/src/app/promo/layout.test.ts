// TASK-2698 — one switch hides subscription on the homepage and /promo: the /promo frame shows
// its subscribe form only while the homepage's NEWSLETTER block is visible, so
// unpublishing that block in admin «Головна» takes the form off both pages.
// The views are stubbed (the element tree is what these tests read); the
// block list comes from a mocked `fetchHomeBlocks`.
jest.mock("@/widgets/promo", () => ({
  PromoView: Object.assign(() => null, { displayName: "PromoView" }),
}));
// `app/home-blocks.tsx` (the homepage's own block rules) imports the widgets
// barrel — heavy client trees this test never renders.
jest.mock("@/widgets", () => ({
  firstQueryTabParams: () => null,
}));
jest.mock("@/shared/api/carousels-server", () => ({
  fetchHomeBlocks: jest.fn(),
}));
jest.mock("@/shared/api/generated/discounts/discounts", () => ({
  getListActiveDiscountsQueryOptions: () => ({
    queryKey: ["/api/discounts/active"],
    queryFn: () => Promise.resolve({ data: [] }),
  }),
}));

import type { PublicHomeBlockEntity } from "@/shared/api/generated/models";
import { fetchHomeBlocks } from "@/shared/api/carousels-server";
import { findPropValues } from "@/shared/test/element-tree";
import PromoLayout from "./layout";

const fetchBlocks = fetchHomeBlocks as jest.MockedFunction<
  typeof fetchHomeBlocks
>;

function block(type: PublicHomeBlockEntity["type"]): PublicHomeBlockEntity {
  return {
    id: `b-${type}`,
    type,
    title: null,
    sortOrder: 0,
    status: "PUBLISHED",
    carousel: null,
    tabs: [],
  };
}

async function showNewsletter(): Promise<unknown[]> {
  const tree = await PromoLayout({ children: null });
  return findPropValues(tree, "showNewsletter");
}

afterEach(() => jest.clearAllMocks());

describe("/promo frame — the subscribe form follows the homepage switch (TASK-2698)", () => {
  it("shows the form while the NEWSLETTER block is visible on the homepage", async () => {
    fetchBlocks.mockResolvedValue([block("HERO"), block("NEWSLETTER")]);

    expect(await showNewsletter()).toEqual([true]);
  });

  it("hides the form once the NEWSLETTER block is unpublished", async () => {
    fetchBlocks.mockResolvedValue([block("HERO"), block("TRUST")]);

    expect(await showNewsletter()).toEqual([false]);
  });

  it("hides the form when the block list cannot be read", async () => {
    fetchBlocks.mockResolvedValue(null);

    expect(await showNewsletter()).toEqual([false]);
  });

  it("follows the homepage's built-in order when the API returns no blocks", async () => {
    // An empty list draws the default homepage, which has the subscribe block —
    // the two pages must not disagree about it.
    fetchBlocks.mockResolvedValue([]);

    expect(await showNewsletter()).toEqual([true]);
  });

  it("reads the public block list, never a preview", async () => {
    fetchBlocks.mockResolvedValue([]);

    await PromoLayout({ children: null });

    expect(fetchBlocks).toHaveBeenCalledTimes(1);
    expect(fetchBlocks).toHaveBeenCalledWith();
  });
});
