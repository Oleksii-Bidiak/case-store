import { useState } from "react";
// The App Router's own Link (what `next/link` resolves to in the app build —
// jest resolves the bare specifier to the Pages Router copy). Its navigation
// runs in React's `onClick` → `linkClicked` → `navigator.navigate`.
import AppLinkImpl from "next/dist/client/app-dir/link";
import type NextLink from "next/link";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

import { dict } from "@/shared/config";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/ui/dialog";
import { act, render, screen, userEvent, waitFor } from "@/shared/test/render";
import {
  UnsavedChangesProvider,
  useDirtyDialogGuard,
  useGuardedNavigate,
  useUnsavedChangesGuard,
} from "./index";

const mockNavigate = jest.fn();
jest.mock("next/dist/client/components/navigator", () => ({
  navigate: (...args: unknown[]) => mockNavigate(...args),
}));
// The prefetch registry pulls the RSC client, which jest cannot load; the
// Link only needs these to mount.
jest.mock("next/dist/client/components/links", () => ({
  IDLE_LINK_STATUS: { pending: false },
  mountLinkInstance: () => null,
  onNavigationIntent: () => {},
  unmountLinkForCurrentNavigation: () => {},
  unmountPrefetchableInstance: () => {},
}));

const mockPush = jest.fn();
const mockRouter = { push: mockPush, replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/products/1",
}));

// The internal module's typings are not the public Link's; it IS that Link.
const AppLink = AppLinkImpl as unknown as typeof NextLink;

const d = dict.canon;

beforeEach(() => {
  mockPush.mockClear();
  mockNavigate.mockClear();
  window.history.replaceState(null, "", "/products/1");
});

function Form({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return null;
}

function Page({
  dirty,
  onLinkClick = () => {},
}: {
  dirty: boolean;
  onLinkClick?: () => void;
}) {
  return (
    // The Link bails out without a mounted App Router.
    <AppRouterContext.Provider value={mockRouter as never}>
      <UnsavedChangesProvider>
        <Form dirty={dirty} />
        <nav>
          <AppLink href="/orders" onClick={onLinkClick}>
            Замовлення
          </AppLink>
          <a href="https://example.com/help">Довідка</a>
          <a href="/orders" target="_blank">
            Нова вкладка
          </a>
          <a href="#seo">До SEO</a>
          <AppLink href="/products/1">Цей товар</AppLink>
          <span data-unsaved-guard="skip">
            <AppLink href="/orders?tab=2">Пропущене</AppLink>
          </span>
        </nav>
      </UnsavedChangesProvider>
    </AppRouterContext.Provider>
  );
}

describe("UnsavedChangesProvider — in-app links (TASK-2538)", () => {
  it("asks on a dirty menu click and navigates on «Вийти»", async () => {
    const onLinkClick = jest.fn();
    render(<Page dirty onLinkClick={onLinkClick} />);

    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));

    expect(
      await screen.findByRole("alertdialog", { name: d.unsavedLeaveTitle }),
    ).toBeInTheDocument();
    // Stopped in the capture phase: next/link never saw the click.
    expect(onLinkClick).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: d.unsavedLeaveConfirm }),
    );

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/orders"));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("stays on «Залишитися»", async () => {
    render(<Page dirty />);

    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));
    await userEvent.click(
      await screen.findByRole("button", { name: d.unsavedLeaveStay }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("lets a clean form's link through to next/link untouched", async () => {
    const onLinkClick = jest.fn();
    render(<Page dirty={false} onLinkClick={onLinkClick} />);

    await userEvent.click(screen.getByRole("link", { name: "Замовлення" }));

    expect(onLinkClick).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("does not ask for a modified click (new tab / window)", async () => {
    const user = userEvent.setup();
    render(<Page dirty />);

    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    await user.keyboard("{/Control}");

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it.each([
    ["an external URL", "Довідка"],
    ["target=_blank", "Нова вкладка"],
    ["a hash on the same page", "До SEO"],
    ["the current URL", "Цей товар"],
    ["a link marked data-unsaved-guard=skip", "Пропущене"],
  ])("does not ask for %s", async (_case, name) => {
    render(<Page dirty />);
    const link = screen.getByRole("link", { name });
    // jsdom would try to "navigate" for real; swallow it after the guard ran.
    link.addEventListener("click", (event) => event.preventDefault());

    await userEvent.click(link);

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("UnsavedChangesProvider — beforeunload (TASK-2538)", () => {
  function fireBeforeUnload(): Event {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event;
  }

  it("is armed only while a form is dirty", () => {
    const { rerender, unmount } = render(<Page dirty={false} />);
    expect(fireBeforeUnload().defaultPrevented).toBe(false);

    rerender(<Page dirty />);
    expect(fireBeforeUnload().defaultPrevented).toBe(true);

    rerender(<Page dirty={false} />);
    expect(fireBeforeUnload().defaultPrevented).toBe(false);

    rerender(<Page dirty />);
    unmount();
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });
});

describe("useGuardedNavigate (TASK-2538)", () => {
  function CancelButton() {
    const navigate = useGuardedNavigate();
    return (
      <button type="button" onClick={() => navigate("/products")}>
        Скасувати
      </button>
    );
  }

  it("pushes straight away while clean and asks while dirty", async () => {
    const { rerender } = render(
      <UnsavedChangesProvider>
        <Form dirty={false} />
        <CancelButton />
      </UnsavedChangesProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Скасувати" }));
    expect(mockPush).toHaveBeenCalledWith("/products");
    mockPush.mockClear();

    rerender(
      <UnsavedChangesProvider>
        <Form dirty />
        <CancelButton />
      </UnsavedChangesProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Скасувати" }));
    expect(mockPush).not.toHaveBeenCalled();

    await userEvent.click(
      await screen.findByRole("button", { name: d.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/products"));
  });
});

describe("useDirtyDialogGuard (TASK-2538)", () => {
  function EditDialog({ dirty }: { dirty: boolean }) {
    const [open, setOpen] = useState(true);
    const onOpenChange = useDirtyDialogGuard(dirty, setOpen);
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Питання</DialogTitle>
          <DialogDescription>Редагування</DialogDescription>
          <button type="button" onClick={() => onOpenChange(false)}>
            Закрити форму
          </button>
        </DialogContent>
      </Dialog>
    );
  }

  it("asks before Esc closes a dirty dialog", async () => {
    render(
      <UnsavedChangesProvider>
        <EditDialog dirty />
      </UnsavedChangesProvider>,
    );

    await userEvent.keyboard("{Escape}");

    expect(
      await screen.findByRole("alertdialog", { name: d.unsavedLeaveTitle }),
    ).toBeInTheDocument();
    // Still open underneath (aria-hidden — so nameless to a role query —
    // while the confirm is on top).
    expect(screen.getByText("Редагування")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: d.unsavedLeaveConfirm }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Питання" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("keeps a dirty dialog open on «Залишитися» (its own «Скасувати»)", async () => {
    render(
      <UnsavedChangesProvider>
        <EditDialog dirty />
      </UnsavedChangesProvider>,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Закрити форму" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: d.unsavedLeaveStay }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("dialog", { name: "Питання" })).toBeInTheDocument();
  });

  it("closes a clean dialog on Esc without asking", async () => {
    render(
      <UnsavedChangesProvider>
        <EditDialog dirty={false} />
      </UnsavedChangesProvider>,
    );

    await userEvent.keyboard("{Escape}");

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Питання" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("registers the dirty dialog with the page guard", () => {
    render(
      <UnsavedChangesProvider>
        <EditDialog dirty />
      </UnsavedChangesProvider>,
    );
    const event = new Event("beforeunload", { cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  });
});
