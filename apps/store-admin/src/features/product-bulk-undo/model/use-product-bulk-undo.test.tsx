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
  getProductControllerAdminFindAllQueryKey,
  getProductControllerFindByIdQueryKey,
} from "@/entities/product";
import { getProductGroupControllerFindByIdQueryKey } from "@/entities/product-group";
import { useProductBulkUndo } from "./use-product-bulk-undo";

const ROWS = [
  { id: "p-1", isActive: true, groupId: "g-old" },
  { id: "p-2", isActive: true, groupId: null },
];

function Harness() {
  const undo = useProductBulkUndo();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          undo.prepare("group", ["p-1", "p-2"], ROWS, "g-new");
          undo.commit();
        }}
      >
        moved
      </button>
      <button type="button" disabled={!undo.canUndo} onClick={undo.undo}>
        undo
      </button>
    </>
  );
}

/**
 * TASK-2532: the undo of a bulk move used to evict the list only, so an open
 * product card kept the group the move had put it in until a reload.
 */
describe("useProductBulkUndo — what the replay refreshes (TASK-2532)", () => {
  it("invalidates the list, every touched product card and the group cards", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch("*/api/products/group", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: { updatedCount: 1 } });
      }),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false },
      },
    });
    const keys = [
      getProductControllerAdminFindAllQueryKey(),
      getProductControllerFindByIdQueryKey("p-1"),
      getProductControllerFindByIdQueryKey("p-2"),
      getProductGroupControllerFindByIdQueryKey("g-old"),
      getProductGroupControllerFindByIdQueryKey("g-new"),
    ];
    for (const key of keys) queryClient.setQueryData(key, { data: {} });
    const untouched = getProductControllerFindByIdQueryKey("p-other");
    queryClient.setQueryData(untouched, { data: {} });

    renderWithProviders(<Harness />, { queryClient });
    await userEvent.click(screen.getByRole("button", { name: "moved" }));
    await userEvent.click(screen.getByRole("button", { name: "undo" }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([
      { ids: ["p-1"], groupId: "g-old" },
      { ids: ["p-2"], groupId: null },
    ]);
    await waitFor(() => {
      for (const key of keys) {
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      }
    });
    expect(queryClient.getQueryState(untouched)?.isInvalidated).toBe(false);
  });
});
