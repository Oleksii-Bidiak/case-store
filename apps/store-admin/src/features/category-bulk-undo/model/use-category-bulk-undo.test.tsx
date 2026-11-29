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
import { useCategoryBulkUndo } from "./use-category-bulk-undo";

// The tree as it was before the bulk HIDE: a shown, a hidden, a shown.
const ROWS = [
  { id: "cat-1", isActive: true },
  { id: "cat-2", isActive: false },
  { id: "cat-3", isActive: true },
];
const TREE = { data: [{ id: "cat-1", name: "Чохли", children: [] }] };

function Harness() {
  const undo = useCategoryBulkUndo();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          undo.prepare(
            ROWS.map((row) => row.id),
            ROWS,
            false,
          );
          undo.commit();
        }}
      >
        hidden
      </button>
      <button type="button" disabled={!undo.canUndo} onClick={undo.undo}>
        undo
      </button>
    </>
  );
}

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
}

describe("useCategoryBulkUndo (TASK-2539)", () => {
  it("re-shows only the categories that were shown, and refreshes tree and cards", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch("*/api/admin/categories/status", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(TREE);
      }),
    );
    const queryClient = makeClient();
    queryClient.setQueryData(
      getAdminCategoryControllerFindByIdQueryKey("cat-1"),
      {
        data: { id: "cat-1", isActive: false },
      },
    );
    renderWithProviders(<Harness />, { queryClient });

    await userEvent.click(screen.getByRole("button", { name: "hidden" }));
    await userEvent.click(screen.getByRole("button", { name: "undo" }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    // cat-2 was hidden before the action — it stays hidden.
    expect(bodies[0]).toEqual({ ids: ["cat-1", "cat-3"], isActive: true });
    await waitFor(() =>
      expect(
        queryClient.getQueryData(getCategoryControllerGetAdminTreeQueryKey()),
      ).toEqual(TREE),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          getAdminCategoryControllerFindByIdQueryKey("cat-1"),
        )?.isInvalidated,
      ).toBe(true),
    );
    expect(screen.getByRole("button", { name: "undo" })).toBeDisabled();
  });

  it("offers nothing when every selected category already had the new status", async () => {
    const committed: Array<number | null> = [];
    function NoChange() {
      const undo = useCategoryBulkUndo();
      return (
        <button
          type="button"
          onClick={() => {
            undo.prepare(["cat-1"], ROWS, true);
            committed.push(undo.commit());
          }}
        >
          shown
        </button>
      );
    }
    renderWithProviders(<NoChange />);
    await userEvent.click(screen.getByRole("button", { name: "shown" }));
    expect(committed).toEqual([null]);
  });
});
