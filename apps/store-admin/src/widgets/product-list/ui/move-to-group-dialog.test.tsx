import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { renderWithProviders, screen, waitFor } from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { MoveToGroupDialog } from "./move-to-group-dialog";

const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: jest.fn(),
    undo: jest.fn(),
  },
}));

const t = dict.products.bulk;

const GROUPS = [
  { id: "group-a", name: "Чохли Clear" },
  { id: "group-b", name: "Чохли Silicone" },
];

function renderDialog(options: { canCreate?: boolean } = {}) {
  const onConfirm = jest.fn();
  const onOpenChange = jest.fn();
  renderWithProviders(
    <MoveToGroupDialog
      open
      onOpenChange={onOpenChange}
      selectedCount={2}
      groups={GROUPS}
      canCreate={options.canCreate ?? true}
      onConfirm={onConfirm}
    />,
  );
  return { onConfirm, onOpenChange };
}

const picker = () => screen.getByRole("combobox", { name: t.groupDialogLabel });
const submit = () => screen.getByRole("button", { name: t.groupSubmit });

function recordCreate(
  reply: (body: unknown) => Response = (body) =>
    HttpResponse.json(
      {
        data: {
          id: "group-new",
          name: (body as { name: string }).name,
          isActive: true,
          axes: [],
        },
      },
      { status: 201 },
    ),
) {
  const bodies: unknown[] = [];
  server.use(
    http.post("*/api/product-groups", async ({ request }) => {
      const body = await request.json();
      bodies.push(body);
      return reply(body);
    }),
  );
  return bodies;
}

describe("MoveToGroupDialog — create a group on the way (TASK-2531)", () => {
  beforeEach(() => toastError.mockClear());

  it("offers «Створити групу» only for a name no group carries", async () => {
    renderDialog();
    await userEvent.type(picker(), "чохли clear");
    expect(
      screen.queryByRole("option", {
        name: t.groupCreateOption("чохли clear"),
      }),
    ).not.toBeInTheDocument();

    await userEvent.clear(picker());
    await userEvent.type(picker(), "Чохли");
    expect(
      screen.getByRole("option", { name: t.groupCreateOption("Чохли") }),
    ).toBeInTheDocument();
  });

  it("does not offer it without products:write", async () => {
    renderDialog({ canCreate: false });
    await userEvent.type(picker(), "Чохли Leather");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.getByText(t.groupDialogEmpty)).toBeInTheDocument();
  });

  it("creates the group from the trimmed name and picks it — by keyboard, without moving", async () => {
    const bodies = recordCreate();
    const { onConfirm } = renderDialog();

    await userEvent.type(picker(), "  Чохли Leather  ");
    await userEvent.keyboard("{ArrowDown}{Enter}");

    await waitFor(() => expect(picker()).toHaveValue("Чохли Leather"));
    expect(bodies).toEqual([{ name: "Чохли Leather" }]);
    expect(onConfirm).not.toHaveBeenCalled();

    expect(submit()).toBeEnabled();
    await userEvent.click(submit());
    expect(onConfirm).toHaveBeenCalledWith("group-new");
  });

  it("keeps the dialog and puts a refused name under the field", async () => {
    const bodies = recordCreate(() =>
      HttpResponse.json(
        {
          statusCode: 400,
          error: "Bad Request",
          message: "Group name must be at most 255 characters",
          fieldErrors: [{ field: "name", constraint: "maxLength" }],
        },
        { status: 400 },
      ),
    );
    const { onConfirm, onOpenChange } = renderDialog();

    await userEvent.type(picker(), "Чохли Leather");
    await userEvent.click(
      screen.getByRole("option", {
        name: t.groupCreateOption("Чохли Leather"),
      }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(dict.forms.tooLong);
    expect(picker()).toHaveAttribute("aria-invalid", "true");
    expect(picker()).toHaveAttribute("aria-describedby", alert.id);
    expect(bodies).toHaveLength(1);
    expect(submit()).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});
