import userEvent from "@testing-library/user-event";
import { renderWithProviders, screen, waitFor } from "@/shared/test/render";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { SetColorDialog } from "./set-color-dialog";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/products",
}));

const t = dict.products.bulk;
const c = dict.canon;

function renderDialog() {
  const onOpenChange = jest.fn();
  renderWithProviders(
    <UnsavedChangesProvider>
      <SetColorDialog
        open
        onOpenChange={onOpenChange}
        selectedCount={2}
        onConfirm={jest.fn()}
      />
    </UnsavedChangesProvider>,
  );
  return onOpenChange;
}

describe("SetColorDialog — unsaved guard (TASK-2538)", () => {
  it("an empty box closes at once", async () => {
    const onOpenChange = renderDialog();
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("a typed colour asks before Esc closes it, and «Залишитися» keeps it", async () => {
    const onOpenChange = renderDialog();
    const input = screen.getByRole("combobox", { name: t.colorDialogLabel });
    await userEvent.type(input, "Чорний");

    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: c.unsavedLeaveStay }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(input).toHaveValue("Чорний");
  });
});
