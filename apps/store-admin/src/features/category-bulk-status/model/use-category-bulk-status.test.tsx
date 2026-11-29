import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import {
  getAdminCategoryControllerFindByIdQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
} from "@/entities/category";
import { useCategoryBulkStatus } from "./use-category-bulk-status";

const TREE = { data: [{ id: "cat-1", name: "Чохли", children: [] }] };

function Harness() {
  const bulk = useCategoryBulkStatus();
  return (
    <button type="button" onClick={() => bulk.setStatus(["cat-1"], true)}>
      show
    </button>
  );
}

describe("useCategoryBulkStatus — the cards it wrote (TASK-2688)", () => {
  it("writes the tree and invalidates the card of every written category, not the others", async () => {
    server.use(
      http.patch("*/api/admin/categories/status", () =>
        HttpResponse.json(TREE),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false },
      },
    });
    for (const id of ["cat-1", "cat-2"]) {
      queryClient.setQueryData(getAdminCategoryControllerFindByIdQueryKey(id), {
        data: { id, isActive: false },
      });
    }
    renderWithProviders(<Harness />, { queryClient });

    await userEvent.click(screen.getByRole("button", { name: "show" }));

    await waitFor(() =>
      expect(
        queryClient.getQueryData(getCategoryControllerGetAdminTreeQueryKey()),
      ).toEqual(TREE),
    );
    expect(
      queryClient.getQueryState(
        getAdminCategoryControllerFindByIdQueryKey("cat-1"),
      )?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(
        getAdminCategoryControllerFindByIdQueryKey("cat-2"),
      )?.isInvalidated,
    ).toBe(false);
  });
});
