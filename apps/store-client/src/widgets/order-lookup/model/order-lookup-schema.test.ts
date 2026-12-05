import { dict } from "@/shared/config";
import { orderLookupSchema } from "./order-lookup-schema";

function phoneMessage(phone: string) {
  const result = orderLookupSchema.safeParse({ number: "#94F5F971", phone });
  if (result.success) return undefined;
  return result.error.issues.find((issue) => issue.path[0] === "phone")
    ?.message;
}

function numberMessage(number: string) {
  const result = orderLookupSchema.safeParse({ number, phone: "0501112233" });
  if (result.success) return undefined;
  return result.error.issues.find((issue) => issue.path[0] === "number")
    ?.message;
}

/** TASK-2051: the human number and the legacy 8 characters, as the API reads them. */
describe("orderLookupSchema number", () => {
  it.each(["10045", "#10045", "№ 10 045", "0871A795", "#94f5f971"])(
    "accepts %s",
    (number) => {
      expect(numberMessage(number)).toBeUndefined();
    },
  );

  it.each(["1234", "010045", "1234567890", "xyz"])("refuses %s", (number) => {
    expect(numberMessage(number)).toBe(dict.orderLookup.errors.numberRequired);
  });
});

/** TASK-1984 (forms Rule 5b): the shared UA `phoneField`, shape first. */
describe("orderLookupSchema phone", () => {
  it.each(["+380 50 111 2233", "0501112233", "(050) 111-22-33"])(
    "accepts %s",
    (phone) => {
      expect(phoneMessage(phone)).toBeUndefined();
    },
  );

  it.each(["050 111 2233 ccc", "12345", "+48 123 456 789"])(
    "refuses %s",
    (phone) => {
      expect(phoneMessage(phone)).toBe(dict.orderLookup.errors.phoneRequired);
    },
  );
});
