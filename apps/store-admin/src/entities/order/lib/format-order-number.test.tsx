import { render, screen } from "@testing-library/react";
import { formatOrderNumber, orderLabel } from "./format-order-number";
import { OrderNumber } from "../ui/order-number";

/**
 * TASK-2051: an order is called «#10045» everywhere — its sequential number —
 * with the full id one hover away. The dashboard, the registry, the order card
 * and the toasts must agree, which is why this lives in the order entity and
 * not in each screen.
 */
const ID = "7c1e9a42-5b1d-4e8a-9c6f-2d7b8e1a4c50";

describe("formatOrderNumber", () => {
  it("is # + the human number", () => {
    expect(formatOrderNumber(10045)).toBe("#10045");
  });

  it("accepts the digits as a string — some payloads carry them that way", () => {
    expect(formatOrderNumber("10045")).toBe("#10045");
  });
});

describe("orderLabel", () => {
  it("names the order by its number when there is one", () => {
    expect(orderLabel(10045, ID)).toBe("#10045");
  });

  it("falls back to the short id, never «#undefined»", () => {
    expect(orderLabel(undefined, ID)).toBe("#7C1E9A42");
    expect(orderLabel(null, ID)).toBe("#7C1E9A42");
  });
});

describe("OrderNumber", () => {
  it("renders the number in mono with the full id as its title", () => {
    render(<OrderNumber number={10045} id={ID} />);
    const number = screen.getByText("#10045");
    expect(number).toHaveAttribute("title", ID);
    expect(number).toHaveClass("font-mono");
  });

  it("shows the short id when the payload has no number", () => {
    render(<OrderNumber id={ID} />);
    expect(screen.getByText("#7C1E9A42")).toHaveAttribute("title", ID);
  });
});
