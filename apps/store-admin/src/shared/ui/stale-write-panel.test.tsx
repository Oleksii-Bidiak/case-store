import { render, screen, userEvent } from "@/shared/test/render";
import { dict } from "@/shared/config";

import { StaleWritePanel } from "./stale-write-panel";

const d = dict.canon;

describe("StaleWritePanel (TASK-2537)", () => {
  it("is an alert that takes focus, says what happened and offers both answers", async () => {
    const onReload = jest.fn();
    const onKeepMine = jest.fn();
    render(<StaleWritePanel onReload={onReload} onKeepMine={onKeepMine} />);

    const panel = screen.getByRole("alert");
    expect(panel).toHaveFocus();
    expect(panel).toHaveTextContent(d.staleWriteBody);

    const reload = screen.getByRole("button", { name: d.staleWriteReload });
    expect(reload).toHaveAccessibleDescription(d.staleWriteReloadHint);
    await userEvent.click(reload);
    await userEvent.click(
      screen.getByRole("button", { name: d.staleWriteKeepMine }),
    );

    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onKeepMine).toHaveBeenCalledTimes(1);
  });

  it("disables both answers while busy and says when the fetch failed", () => {
    const { rerender } = render(
      <StaleWritePanel
        busy="reload"
        onReload={jest.fn()}
        onKeepMine={jest.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveAttribute("aria-busy", "true");
    expect(
      screen.getByRole("button", { name: d.staleWriteReload }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: d.staleWriteKeepMine }),
    ).toBeDisabled();

    rerender(
      <StaleWritePanel
        fetchFailed
        onReload={jest.fn()}
        onKeepMine={jest.fn()}
      />,
    );
    expect(screen.getByText(d.staleWriteFetchFailed)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: d.staleWriteReload }),
    ).toBeEnabled();
  });
});
