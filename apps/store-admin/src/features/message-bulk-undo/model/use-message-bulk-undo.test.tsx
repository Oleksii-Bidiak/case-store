import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { getAdminContactUnreadCountQueryKey } from "@/entities/contact";
import {
  useMessageBulkUndo,
  type MessageBulkUndoRow,
} from "./use-message-bulk-undo";

// Before a bulk «Прочитано»: two new, one in progress, one already read.
const ROWS: MessageBulkUndoRow[] = [
  { id: "m-1", status: "NEW" },
  { id: "m-2", status: "IN_PROGRESS" },
  { id: "m-3", status: "NEW" },
  { id: "m-4", status: "READ" },
];

function Harness() {
  const undo = useMessageBulkUndo();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          undo.prepare(
            ROWS.map((row) => row.id),
            ROWS,
            "READ",
          );
          undo.commit();
        }}
      >
        read
      </button>
      <button type="button" disabled={!undo.canUndo} onClick={undo.undo}>
        undo
      </button>
    </>
  );
}

describe("useMessageBulkUndo (TASK-2539)", () => {
  it("puts each message back to its own status and refreshes the unread badge", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch("*/api/contact/admin/status", async ({ request }) => {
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
    queryClient.setQueryData(getAdminContactUnreadCountQueryKey(), {
      data: { count: 0 },
    });
    renderWithProviders(<Harness />, { queryClient });

    await userEvent.click(screen.getByRole("button", { name: "read" }));
    await userEvent.click(screen.getByRole("button", { name: "undo" }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    // m-4 was read already — nothing to put back.
    expect(bodies).toEqual([
      { ids: ["m-1", "m-3"], status: "NEW" },
      { ids: ["m-2"], status: "IN_PROGRESS" },
    ]);
    await waitFor(() =>
      expect(
        queryClient.getQueryState(getAdminContactUnreadCountQueryKey())
          ?.isInvalidated,
      ).toBe(true),
    );
  });

  it("a failed step keeps the rest on offer", async () => {
    let calls = 0;
    server.use(
      http.patch("*/api/contact/admin/status", () => {
        calls += 1;
        return calls === 2
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json({ data: { updatedCount: 1 } });
      }),
    );
    renderWithProviders(<Harness />);

    await userEvent.click(screen.getByRole("button", { name: "read" }));
    await userEvent.click(screen.getByRole("button", { name: "undo" }));
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "undo" })).toBeEnabled(),
    );

    await userEvent.click(screen.getByRole("button", { name: "undo" }));
    await waitFor(() => expect(calls).toBe(3));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "undo" })).toBeDisabled(),
    );
  });
});
