import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeLaunchChecklist } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { LaunchChecklistRestore } from "./launch-checklist-restore";

const restoreName = dict.header.sectionHelpLaunchRestore;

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

function serve(checklist: ReturnType<typeof makeLaunchChecklist>) {
  const requests: string[] = [];
  server.use(
    http.get("*/api/admin/dashboard/launch", () => {
      requests.push("GET");
      return HttpResponse.json({ data: checklist });
    }),
  );
  return requests;
}

describe("LaunchChecklistRestore (TASK-2528)", () => {
  it("brings the hidden list back for an admin: PUT hidden=false, then gone", async () => {
    serve(makeLaunchChecklist({ hidden: true }));
    const bodies: unknown[] = [];
    server.use(
      http.put("*/api/admin/dashboard/launch/hidden", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: makeLaunchChecklist() });
      }),
    );
    const onRestored = jest.fn();
    const user = userEvent.setup();
    renderWithProviders(<LaunchChecklistRestore onRestored={onRestored} />, {
      auth: { isAdmin: true },
    });

    await user.click(await screen.findByRole("button", { name: restoreName }));

    await waitFor(() => expect(bodies).toEqual([{ hidden: false }]));
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    // The cache now says «shown» — the button has nothing left to offer.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: restoreName }),
      ).not.toBeInTheDocument(),
    );
  });

  it("is offered to the owner as well", async () => {
    serve(makeLaunchChecklist({ hidden: true }));
    renderWithProviders(<LaunchChecklistRestore />, {
      auth: { isOwner: true },
    });
    expect(
      await screen.findByRole("button", { name: restoreName }),
    ).toBeInTheDocument();
  });

  it("is not offered while the list is shown", async () => {
    const requests = serve(makeLaunchChecklist());
    renderWithProviders(<LaunchChecklistRestore />, {
      auth: { isAdmin: true },
    });
    await waitFor(() => expect(requests).toEqual(["GET"]));
    expect(
      screen.queryByRole("button", { name: restoreName }),
    ).not.toBeInTheDocument();
  });

  it("is not offered once every step is done", async () => {
    const requests = serve(
      makeLaunchChecklist({ hidden: true, steps: ALL_DONE }),
    );
    renderWithProviders(<LaunchChecklistRestore />, {
      auth: { isAdmin: true },
    });
    await waitFor(() => expect(requests).toEqual(["GET"]));
    expect(
      screen.queryByRole("button", { name: restoreName }),
    ).not.toBeInTheDocument();
  });

  it("asks nothing and offers nothing to a manager", async () => {
    const requests = serve(makeLaunchChecklist({ hidden: true }));
    renderWithProviders(<LaunchChecklistRestore />, {
      auth: { permissions: ["analytics:read", "orders:read"] },
    });
    // Give a stray request time to happen.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual([]);
    expect(
      screen.queryByRole("button", { name: restoreName }),
    ).not.toBeInTheDocument();
  });
});
