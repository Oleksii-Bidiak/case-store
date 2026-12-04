import { renderWithProviders, screen } from "@/shared/test/render";
import { dict } from "@/shared/config";
import { OrderTotalsBreakdown } from "./order-totals-breakdown";

const base = {
  subtotal: "998.00",
  discount: "0.00",
  tax: "0.00",
  total: "998.00",
};

function shippingCell() {
  return screen.getByText(dict.order.shipping)
    .nextElementSibling as HTMLElement;
}

/**
 * TASK-647: «Доставка» in the order summary has three faces, and a booked 0
 * nobody priced is never «Безкоштовно».
 */
describe("OrderTotalsBreakdown — delivery (TASK-647)", () => {
  it("prints a priced delivery as money, with no note", () => {
    renderWithProviders(
      <OrderTotalsBreakdown {...base} shippingCost="70.00" total="1068.00" />,
    );
    expect(shippingCell().textContent?.replace(/\s/g, "")).toBe("70₴");
    expect(
      screen.queryByText(dict.order.deliveryBlock.totalWithoutShipping),
    ).toBeNull();
  });

  it("reads a free delivery as «Безкоштовно» (pickup, courier over the threshold)", () => {
    renderWithProviders(<OrderTotalsBreakdown {...base} shippingCost="0.00" />);
    expect(shippingCell()).toHaveTextContent(dict.order.shippingFree);
    expect(
      screen.queryByText(dict.order.deliveryBlock.totalWithoutShipping),
    ).toBeNull();
  });

  it("says «Уточнить оператор» in muted italic and notes the total under «Разом»", () => {
    renderWithProviders(
      <OrderTotalsBreakdown {...base} shippingCost="0.00" shippingPending />,
    );
    expect(shippingCell()).toHaveTextContent(dict.order.shippingPending);
    expect(shippingCell()).toHaveClass("italic", "text-muted-foreground");
    expect(screen.queryByText(dict.order.shippingFree)).toBeNull();
    expect(
      screen.getByText(dict.order.deliveryBlock.totalWithoutShipping),
    ).toHaveClass("text-xs");
  });

  // TASK-2054 (owner decision B-13): the recipient pays Nova Poshta at the
  // branch. The estimate is a reference beside the row, «Разом» is the goods,
  // and the note says what the branch collects.
  describe("Nova Poshta paid at the branch (TASK-2054)", () => {
    const flat = (el: Element) => el.textContent?.replace(/\s/g, " ") ?? "";

    it("shows the estimate and, for cash on delivery, the order AND the delivery", () => {
      renderWithProviders(
        <OrderTotalsBreakdown
          {...base}
          shippingCost="0.00"
          npAtBranch={{ estimate: "95.00", paymentMethod: "ON_DELIVERY" }}
        />,
      );
      expect(flat(shippingCell())).toBe("≈ 95 ₴, оплата у відділенні");
      expect(
        screen.getByText(
          /^У відділенні сплатите замовлення 998\s₴ і доставку за тарифом Нової Пошти \(≈ 95\s₴\)$/,
        ),
      ).toHaveClass("text-xs");
      expect(screen.queryByText(dict.order.shippingFree)).toBeNull();
      expect(screen.queryByText(dict.order.shippingPending)).toBeNull();
    });

    it("leaves only the delivery for the branch when paid by card", () => {
      renderWithProviders(
        <OrderTotalsBreakdown
          {...base}
          shippingCost="0.00"
          npAtBranch={{ estimate: "95.00", paymentMethod: "ONLINE" }}
        />,
      );
      expect(
        screen.getByText(
          /^Доставку \(≈ 95\s₴\) сплатите у відділенні Нової Пошти$/,
        ),
      ).toBeInTheDocument();
    });

    it("reads «За тарифом Нової Пошти» without an estimate", () => {
      renderWithProviders(
        <OrderTotalsBreakdown
          {...base}
          shippingCost="0.00"
          npAtBranch={{ estimate: null, paymentMethod: "ON_DELIVERY" }}
        />,
      );
      expect(shippingCell()).toHaveTextContent(
        "За тарифом Нової Пошти, оплата у відділенні",
      );
      expect(
        screen.getByText(
          /^У відділенні сплатите замовлення 998\s₴ і доставку за тарифом Нової Пошти$/,
        ),
      ).toBeInTheDocument();
    });

    it("prints a legacy NP order priced into the total as money, with no note", () => {
      renderWithProviders(
        <OrderTotalsBreakdown
          {...base}
          shippingCost="70.00"
          total="1068.00"
          npAtBranch={{ estimate: null, paymentMethod: "ON_DELIVERY" }}
        />,
      );
      expect(shippingCell().textContent?.replace(/\s/g, "")).toBe("70₴");
      expect(screen.queryByText(/У відділенні сплатите/)).toBeNull();
    });
  });

  it("lets a quoted sum win over a stale pending flag", () => {
    renderWithProviders(
      <OrderTotalsBreakdown
        {...base}
        shippingCost="120.00"
        shippingPending
        total="1118.00"
      />,
    );
    expect(shippingCell().textContent?.replace(/\s/g, "")).toBe("120₴");
    expect(
      screen.queryByText(dict.order.deliveryBlock.totalWithoutShipping),
    ).toBeNull();
  });
});
