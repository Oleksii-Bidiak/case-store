import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import type { BulkCompatMode } from "@/entities/device";
import { useProductBulkCompat } from "./use-product-bulk-compat";

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const t = dict.bulkCompat;
const r = dict.common.registry;
const IDS = ["p-1", "p-2"];
const NAMES: Record<string, string> = {
  "p-1": "Чохол Clear для iPhone 15",
  "p-2": "Скло для iPhone 15",
};

function stubBulk() {
  const bodies: unknown[] = [];
  server.use(
    http.put("*/api/admin/devices/compat/bulk", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ data: { updatedProducts: IDS.length } });
    }),
  );
  return bodies;
}

function Harness({ withNames = true }: { withNames?: boolean }) {
  const bulk = useProductBulkCompat({
    nameOf: withNames ? (id) => NAMES[id] : undefined,
  });
  const run = (mode: BulkCompatMode) => () =>
    bulk.run(IDS, { mode, series: [], deviceModelIds: ["m-1"] });
  return (
    <>
      <button type="button" onClick={run("add")}>
        add
      </button>
      <button type="button" onClick={run("remove")}>
        remove
      </button>
      <button type="button" onClick={run("replace")}>
        replace
      </button>
      {bulk.confirmDialog}
    </>
  );
}

/**
 * TASK-2539: the bulk compat change has no «Скасувати», so in the bulk flow
 * every mode asks first, listing the products and saying it cannot be undone.
 */
describe("useProductBulkCompat — the irreversible list (TASK-2539)", () => {
  it.each([
    ["add", t.addConfirm(2), t.addConfirmLabel],
    ["remove", t.removeConfirm(2), t.removeConfirmLabel],
    ["replace", t.replaceConfirm(2), t.replaceConfirmLabel],
  ])(
    "%s: lists the products and says it cannot be undone, then writes",
    async (mode, description, confirmLabel) => {
      const user = userEvent.setup();
      const bodies = stubBulk();
      renderWithProviders(<Harness />);

      await user.click(screen.getByRole("button", { name: mode }));
      const prompt = await screen.findByRole("alertdialog");
      expect(prompt).toHaveTextContent(description);
      const list = within(prompt).getByRole("list", {
        name: r.confirmListAria,
      });
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual([NAMES["p-1"], NAMES["p-2"]]);
      expect(prompt).toHaveTextContent(r.cannotUndo);
      expect(bodies).toHaveLength(0);

      await user.click(
        within(prompt).getByRole("button", { name: confirmLabel }),
      );
      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toMatchObject({ productIds: IDS, mode });
    },
  );

  it("cancel writes nothing", async () => {
    const user = userEvent.setup();
    const bodies = stubBulk();
    renderWithProviders(<Harness />);

    await user.click(screen.getByRole("button", { name: "add" }));
    const prompt = await screen.findByRole("alertdialog");
    await user.click(
      within(prompt).getByRole("button", { name: dict.common.cancel }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(bodies).toHaveLength(0);
  });

  it("outside the bulk flow (no names) a single «Додати» still goes out on the click", async () => {
    const user = userEvent.setup();
    const bodies = stubBulk();
    renderWithProviders(<Harness withNames={false} />);

    await user.click(screen.getByRole("button", { name: "add" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
