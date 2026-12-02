import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeLaunchChecklist } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { DashboardView } from "./dashboard-view";

const d = dict.dashboard;

const ALL_DONE = {
  contacts: true,
  storeIdentity: true,
  legalPages: true,
  delivery: true,
  category: true,
  product: true,
  firstOrder: true,
  secondStaff: true,
};

/** Counts GETs of the checklist; answers with `checklist`. */
function serveLaunch(checklist = makeLaunchChecklist()) {
  const requests: string[] = [];
  server.use(
    http.get("*/api/admin/dashboard/launch", () => {
      requests.push("GET");
      return HttpResponse.json({ data: checklist });
    }),
  );
  return requests;
}

const launchRegion = () =>
  screen.queryByRole("region", { name: d.launchTitle });

beforeEach(() => {
  // An admin holds analytics:read — the summary block is not under test here.
  server.use(
    http.get("*/api/admin/dashboard/summary", () =>
      HttpResponse.json({ message: "nope", statusCode: 500 }, { status: 500 }),
    ),
  );
});

describe("DashboardView — «Запуск магазину» (TASK-2528)", () => {
  it("shows the list first under the heading for an admin", async () => {
    serveLaunch();
    renderWithProviders(<DashboardView />, { auth: { isAdmin: true } });

    expect(
      await screen.findByRole("region", { name: d.launchTitle }),
    ).toBeInTheDocument();
    expect(screen.getByText(d.launchProgress(3, 8))).toBeInTheDocument();
  });

  it("neither asks for nor shows the list to a manager", async () => {
    const requests = serveLaunch();
    renderWithProviders(<DashboardView />, {
      auth: { permissions: ["orders:read"] },
    });

    await screen.findByText(d.lastOrders);
    expect(requests).toEqual([]);
    expect(launchRegion()).not.toBeInTheDocument();
  });

  it("does not ask while the permissions are still loading", async () => {
    const requests = serveLaunch();
    renderWithProviders(<DashboardView />, {
      auth: { isAdmin: true, arePermissionsLoading: true },
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual([]);
    expect(launchRegion()).not.toBeInTheDocument();
  });

  it("renders nothing when the shop hid the list", async () => {
    const requests = serveLaunch(makeLaunchChecklist({ hidden: true }));
    renderWithProviders(<DashboardView />, { auth: { isAdmin: true } });

    await waitFor(() => expect(requests).toEqual(["GET"]));
    await screen.findByText(d.lastOrders);
    expect(launchRegion()).not.toBeInTheDocument();
  });

  it("renders nothing once every step is done", async () => {
    const requests = serveLaunch(makeLaunchChecklist({ steps: ALL_DONE }));
    renderWithProviders(<DashboardView />, { auth: { isAdmin: true } });

    await waitFor(() => expect(requests).toEqual(["GET"]));
    await screen.findByText(d.lastOrders);
    expect(launchRegion()).not.toBeInTheDocument();
  });

  it("«Сховати» sends hidden: true and the list disappears", async () => {
    serveLaunch();
    const bodies: unknown[] = [];
    server.use(
      http.put("*/api/admin/dashboard/launch/hidden", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          data: makeLaunchChecklist({ hidden: true }),
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<DashboardView />, { auth: { isAdmin: true } });

    await screen.findByRole("region", { name: d.launchTitle });
    await user.click(screen.getByRole("button", { name: d.launchHide }));

    await waitFor(() => expect(launchRegion()).not.toBeInTheDocument());
    expect(bodies).toEqual([{ hidden: true }]);
    // The focused button left with the card — focus lands on the heading,
    // not on <body>, so a keyboard user does not start over from the top.
    expect(screen.getByRole("heading", { name: d.heading })).toHaveFocus();
  });

  it("re-counts on every visit, even while the cached list is fresh", async () => {
    const requests = serveLaunch();
    // The app's own defaults: a 5-minute staleTime, the cache kept on unmount.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 5 * 60 * 1000 },
      },
    });
    const first = renderWithProviders(<DashboardView />, {
      auth: { isAdmin: true },
      queryClient,
    });
    await waitFor(() => expect(requests).toEqual(["GET"]));
    first.unmount();

    renderWithProviders(<DashboardView />, {
      auth: { isAdmin: true },
      queryClient,
    });

    await waitFor(() => expect(requests).toEqual(["GET", "GET"]));
    queryClient.clear();
  });

  it("says when the list failed to load, with «Повторити»", async () => {
    server.use(
      http.get("*/api/admin/dashboard/launch", () =>
        HttpResponse.json(
          { message: "nope", statusCode: 500 },
          { status: 500 },
        ),
      ),
    );
    renderWithProviders(<DashboardView />, { auth: { isAdmin: true } });

    expect(await screen.findByText(d.launchLoadError)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: d.launchTitle }),
    ).toBeInTheDocument();
  });
});
