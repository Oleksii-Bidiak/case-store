import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { OrderCreateForm } from "./order-create-form";

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, replace: jest.fn() }),
  usePathname: () => "/orders/new",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

/**
 * `/orders/new` and the unsaved-changes guard (TASK-2538): «Скасувати» is a
 * programmatic leave, so it goes through `useGuardedNavigate` — a half-made
 * order asks first, an untouched one leaves at once.
 */

const t = dict.orderCreate;
const c = dict.canon;

function renderForm() {
  return renderWithProviders(
    <UnsavedChangesProvider>
      <OrderCreateForm />
    </UnsavedChangesProvider>,
  );
}

function field(name: string): HTMLInputElement {
  const element = document.getElementById(`order-create-${name}`);
  if (element === null) throw new Error(`No field order-create-${name}`);
  return element as HTMLInputElement;
}

beforeEach(() => {
  mockBack.mockClear();
  mockPush.mockClear();
});

describe("OrderCreateForm — «Скасувати» with a draft (TASK-2538)", () => {
  it("leaves an untouched form at once", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: t.cancel }));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });

  it("asks first once something is typed, and leaves only on «Вийти»", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(field("contactFirstName"), "Ірина");
    await user.click(screen.getByRole("button", { name: t.cancel }));

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockBack).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: c.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  });
});
