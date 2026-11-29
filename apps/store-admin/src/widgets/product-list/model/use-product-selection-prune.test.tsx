import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { server } from "@/shared/test/msw-server";
import {
  PRUNE_CHUNK_SIZE,
  useProductSelectionPrune,
} from "./use-product-selection-prune";

/**
 * The kept-selection re-check (TASK-2530): off-page ids only, in chunks the
 * API accepts, with the current filter — and never a prune off a failure.
 */

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Answers with every asked id except those in `gone`. */
function stubIds(gone: ReadonlySet<string> = new Set(), status = 200) {
  const asked: URLSearchParams[] = [];
  server.use(
    http.get("*/api/products/admin/list", ({ request }) => {
      const params = new URL(request.url).searchParams;
      asked.push(params);
      if (status !== 200) {
        return HttpResponse.json({ message: "boom" }, { status });
      }
      const rows = (params.get("ids") ?? "")
        .split(",")
        .filter((id) => !gone.has(id))
        .map((id) => ({ id, name: id }));
      return HttpResponse.json({
        data: rows,
        meta: { total: rows.length, page: 1, limit: 100, totalPages: 1 },
      });
    }),
  );
  return asked;
}

const ids = (count: number) =>
  Array.from({ length: count }, (_, i) => `p-${String(i).padStart(3, "0")}`);

describe("useProductSelectionPrune", () => {
  it("asks for the off-page ids in chunks of at most 100, with the filter", async () => {
    const asked = stubIds(new Set(["p-005", "p-140"]));
    const onRows = jest.fn();
    const onPruned = jest.fn();
    const selected = new Set(ids(150));

    renderHook(
      () =>
        useProductSelectionPrune({
          selectedIds: selected,
          pageIds: ["p-000"],
          filter: { isActive: true, search: "case" },
          enabled: true,
          onRows,
          onPruned,
        }),
      { wrapper },
    );

    await waitFor(() => expect(onPruned).toHaveBeenCalledTimes(1));
    expect(asked).toHaveLength(2);
    const sent = asked.flatMap((params) => params.get("ids")!.split(","));
    expect(sent).toHaveLength(149);
    expect(sent).not.toContain("p-000");
    for (const params of asked) {
      expect(params.get("ids")!.split(",").length).toBeLessThanOrEqual(
        PRUNE_CHUNK_SIZE,
      );
      expect(params.get("isActive")).toBe("true");
      expect(params.get("search")).toBe("case");
    }
    expect(onPruned).toHaveBeenCalledWith(["p-005", "p-140"]);
    expect(onRows).toHaveBeenCalledTimes(1);
    expect(onRows.mock.calls[0][0]).toHaveLength(147);
  });

  it("prunes nothing when a re-check fails", async () => {
    const asked = stubIds(new Set(), 500);
    const onPruned = jest.fn();
    renderHook(
      () =>
        useProductSelectionPrune({
          selectedIds: new Set(["a", "b"]),
          pageIds: [],
          filter: {},
          enabled: true,
          onRows: jest.fn(),
          onPruned,
        }),
      { wrapper },
    );

    await waitFor(() => expect(asked).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onPruned).not.toHaveBeenCalled();
  });

  it("asks nothing while disabled or when every pick is on the page", async () => {
    const asked = stubIds();
    renderHook(
      () => [
        useProductSelectionPrune({
          selectedIds: new Set(["a"]),
          pageIds: [],
          filter: {},
          enabled: false,
          onRows: jest.fn(),
          onPruned: jest.fn(),
        }),
        useProductSelectionPrune({
          selectedIds: new Set(["a"]),
          pageIds: ["a"],
          filter: {},
          enabled: true,
          onRows: jest.fn(),
          onPruned: jest.fn(),
        }),
      ],
      { wrapper },
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toHaveLength(0);
  });
});
