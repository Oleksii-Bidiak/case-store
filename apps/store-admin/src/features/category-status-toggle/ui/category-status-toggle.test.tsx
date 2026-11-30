import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import { getCategoryControllerGetAdminTreeQueryKey } from "@/entities/category";
import {
  beginReorder,
  endReorder,
  resetReorderLock,
} from "@/shared/lib/reorder-lock";
import { CategoryStatusToggle } from "./category-status-toggle";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AT = "2026-07-01T00:00:00.000Z";

/** Count the deactivate calls the component actually makes. */
function stubDeactivate(calls: string[]) {
  server.use(
    http.patch("*/api/admin/categories/:id/deactivate", ({ params }) => {
      calls.push(String(params.id));
      return HttpResponse.json({ data: { id: params.id, isActive: false } });
    }),
  );
}

// TASK-812: the prompt is an AlertDialog now. A `window.confirm` call anywhere
// in this flow is a regression, so the spy stays — asserting it is never hit.
const confirmSpy = jest.spyOn(window, "confirm");

afterEach(() => confirmSpy.mockReset());

describe("CategoryStatusToggle — blast radius (TASK-291-I, §3.11)", () => {
  it("a node WITH descendants: CANCEL → ZERO mutation calls, focus back on the toggle", async () => {
    const calls: string[] = [];
    stubDeactivate(calls);

    renderWithProviders(
      <CategoryStatusToggle
        categoryId={ID}
        updatedAt={AT}
        isActive
        name="Alpha"
        descendantCount={3}
      />,
    );

    const button = screen.getByRole("button", {
      name: dict.statusToggle.categoryDeactivate,
    });
    await userEvent.click(button);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      dict.categories.tree.deactivateConfirm("Alpha", 3),
    );
    // The safe answer holds initial focus — a stray Enter cancels.
    expect(
      screen.getByRole("button", { name: dict.common.cancel }),
    ).toHaveFocus();

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(calls).toEqual([]);
    await waitFor(() => expect(button).toHaveFocus());
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("a node WITH descendants: ACCEPT → exactly ONE call, and the count was shown first", async () => {
    const calls: string[] = [];
    stubDeactivate(calls);

    renderWithProviders(
      <CategoryStatusToggle
        categoryId={ID}
        updatedAt={AT}
        isActive
        name="Alpha"
        descendantCount={3}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    );

    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "„Alpha“ буде приховано разом із 3 підкатегоріями",
    );
    // Nothing is sent while the question is on screen.
    expect(calls).toEqual([]);

    // Wave 198: the confirm button says what the row's badge will say — «Приховати».
    await userEvent.click(
      screen.getByRole("button", { name: dict.categories.tree.hideConfirm }),
    );

    await waitFor(() => expect(calls).toEqual([ID]));
    expect(calls).toHaveLength(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("a LEAF node shows NO confirmation at all", async () => {
    const calls: string[] = [];
    stubDeactivate(calls);

    renderWithProviders(
      <CategoryStatusToggle
        categoryId={ID}
        updatedAt={AT}
        isActive
        name="Leaf"
        descendantCount={0}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    );

    await waitFor(() => expect(calls).toEqual([ID]));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("invalidates the admin-tree query key on success (§3.11)", async () => {
    const calls: string[] = [];
    stubDeactivate(calls);

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    renderWithProviders(
      <CategoryStatusToggle
        categoryId={ID}
        updatedAt={AT}
        isActive
        name="Leaf"
      />,
      { queryClient },
    );

    await userEvent.click(
      screen.getByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    );

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: getCategoryControllerGetAdminTreeQueryKey(),
      }),
    );
  });
});

describe("CategoryStatusToggle — the row's version (TASK-2673)", () => {
  const deactivateButton = () =>
    screen.getByRole("button", { name: dict.statusToggle.categoryDeactivate });

  it("sends the category's updatedAt", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch(
        "*/api/admin/categories/:id/deactivate",
        async ({ params, request }) => {
          bodies.push(await request.json());
          return HttpResponse.json({
            data: { id: params.id, isActive: false },
          });
        },
      ),
    );
    renderWithProviders(
      <CategoryStatusToggle categoryId={ID} updatedAt={AT} isActive />,
    );

    await userEvent.click(deactivateButton());

    await waitFor(() => expect(bodies).toEqual([{ expectedUpdatedAt: AT }]));
  });

  it("a stale toggle says so and re-reads the tree", async () => {
    const error = jest.spyOn(toast, "error").mockImplementation(() => "");
    server.use(
      http.patch("*/api/admin/categories/:id/deactivate", () =>
        HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        ),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    renderWithProviders(
      <CategoryStatusToggle categoryId={ID} updatedAt={AT} isActive />,
      { queryClient },
    );

    await userEvent.click(deactivateButton());

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(dict.categories.toastStatusStale),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: getCategoryControllerGetAdminTreeQueryKey(),
    });
    expect(error).not.toHaveBeenCalledWith(dict.categories.toastStatusFailed);
    error.mockRestore();
  });

  it("any other failure says so (it used to be silent)", async () => {
    const error = jest.spyOn(toast, "error").mockImplementation(() => "");
    server.use(
      http.patch("*/api/admin/categories/:id/deactivate", () =>
        HttpResponse.json({ message: "boom" }, { status: 500 }),
      ),
    );
    renderWithProviders(
      <CategoryStatusToggle categoryId={ID} updatedAt={AT} isActive />,
    );

    await userEvent.click(deactivateButton());

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(dict.categories.toastStatusFailed),
    );
    error.mockRestore();
  });

  it("stays disabled until the tree refetch has settled", async () => {
    let releaseTree: () => void = () => undefined;
    const treeHeld = new Promise<void>((resolve) => {
      releaseTree = resolve;
    });
    server.use(
      http.patch("*/api/admin/categories/:id/deactivate", ({ params }) =>
        HttpResponse.json({ data: { id: params.id, isActive: false } }),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    jest
      .spyOn(queryClient, "invalidateQueries")
      .mockImplementation(() => treeHeld);
    renderWithProviders(
      <CategoryStatusToggle categoryId={ID} updatedAt={AT} isActive />,
      { queryClient },
    );

    await userEvent.click(deactivateButton());

    await waitFor(() => expect(deactivateButton()).toBeDisabled());
    releaseTree();
    await waitFor(() => expect(deactivateButton()).toBeEnabled());
  });

  it("during a tree move the re-read waits for the move, then runs — never skipped", async () => {
    server.use(
      http.patch("*/api/admin/categories/:id/deactivate", ({ params }) =>
        HttpResponse.json({ data: { id: params.id, isActive: false } }),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    beginReorder("categories");
    try {
      renderWithProviders(
        <CategoryStatusToggle categoryId={ID} updatedAt={AT} isActive />,
        { queryClient },
      );

      await userEvent.click(deactivateButton());

      // The write landed, but the move is still saving: no re-read yet, and
      // the row stays disabled — its version is the one the toggle replaced.
      await waitFor(() => expect(deactivateButton()).toBeDisabled());
      expect(invalidate).not.toHaveBeenCalledWith({
        queryKey: getCategoryControllerGetAdminTreeQueryKey(),
      });

      endReorder("categories");

      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({
          queryKey: getCategoryControllerGetAdminTreeQueryKey(),
        }),
      );
      await waitFor(() => expect(deactivateButton()).toBeEnabled());
    } finally {
      resetReorderLock();
    }
  });
});
