import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { getProductControllerFindByIdQueryKey } from "@/entities/product";
import { getProductGroupControllerFindByIdQueryKey } from "@/entities/product-group";
import { useProductBulkGroup } from "./use-product-bulk-group";

function Harness() {
  const bulk = useProductBulkGroup();
  return (
    <button type="button" onClick={() => bulk.setGroup(["p-1"], "g-new")}>
      move
    </button>
  );
}

describe("useProductBulkGroup — what the write refreshes (TASK-2532)", () => {
  it("invalidates the moved product's card and the group cards, not just the list", async () => {
    server.use(
      http.patch("*/api/products/group", () =>
        HttpResponse.json({ data: { updatedCount: 1 } }),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false },
      },
    });
    const card = getProductControllerFindByIdQueryKey("p-1");
    const group = getProductGroupControllerFindByIdQueryKey("g-old");
    queryClient.setQueryData(card, { data: {} });
    queryClient.setQueryData(group, { data: {} });

    renderWithProviders(<Harness />, { queryClient });
    await userEvent.click(screen.getByRole("button", { name: "move" }));

    await waitFor(() =>
      expect(queryClient.getQueryState(card)?.isInvalidated).toBe(true),
    );
    expect(queryClient.getQueryState(group)?.isInvalidated).toBe(true);
  });
});
