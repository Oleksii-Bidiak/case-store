import { OrderRefusalReason } from "@/shared/api";
import {
  ORDER_REFUSAL_REASONS,
  orderRefusalReasonLabel,
} from "./refusal-reason";

describe("orderRefusalReasonLabel (TASK-2050)", () => {
  it.each([
    [OrderRefusalReason.REFUSED_AT_PICKUP, "Відмовився при отриманні"],
    [OrderRefusalReason.NOT_PICKED_UP, "Не забрав у відділенні"],
  ])("words %s as «%s»", (reason, label) => {
    expect(orderRefusalReasonLabel(reason)).toBe(label);
  });

  it("falls back to the raw value for a reason it does not know", () => {
    expect(orderRefusalReasonLabel("LOST_IN_TRANSIT")).toBe("LOST_IN_TRANSIT");
  });

  it("offers every reason the API has, each once", () => {
    expect([...ORDER_REFUSAL_REASONS].sort()).toEqual(
      Object.values(OrderRefusalReason).sort(),
    );
  });
});
