import { dict } from "@/shared/config";
import {
  placeProductSaveError,
  productSaveErrorMessage,
  productStockChangedTo,
} from "./save-error";

/** The shape axios rejects with, as far as the error helpers read it. */
function apiError(status: number, data: Record<string, unknown>) {
  return { response: { status, data } };
}

describe("productSaveErrorMessage", () => {
  it("words a 409 PRODUCT_CATEGORY_BUSY itself — a retry, nothing written", () => {
    expect(
      productSaveErrorMessage(
        apiError(409, {
          error: "PRODUCT_CATEGORY_BUSY",
          message:
            "Categories are being changed right now — try again in a moment",
          statusCode: 409,
        }),
      ),
    ).toBe(dict.productForm.errorCategoryBusy);
  });

  it("words a 400 PRODUCT_CATEGORY_GONE itself — pick another category", () => {
    expect(
      productSaveErrorMessage(
        apiError(400, {
          error: "PRODUCT_CATEGORY_GONE",
          message: "Category not found",
          statusCode: 400,
        }),
      ),
    ).toBe(dict.productForm.errorCategoryGone);
  });

  it("keeps the server's own words for any other refusal (TASK-397)", () => {
    expect(
      productSaveErrorMessage(
        apiError(409, {
          error: "Conflict",
          message: "A product with this SKU already exists",
          statusCode: 409,
        }),
      ),
    ).toBe("A product with this SKU already exists");
  });

  it("does not take the code alone as proof — the status decides", () => {
    expect(
      productSaveErrorMessage(
        apiError(500, { error: "PRODUCT_CATEGORY_BUSY", message: "boom" }),
      ),
    ).toBe("boom");
  });

  it("is undefined when the server said nothing, so the caller falls back", () => {
    expect(productSaveErrorMessage(new Error("network"))).toBeUndefined();
  });
});

/**
 * TASK-2704: a sale or a return moved the stock while the form was open. The
 * refusal is about one field — «Вільно, шт» — so it lands there (Rule 6b).
 */
describe("a 409 STOCK_CHANGED", () => {
  const stockChanged = (currentStock: unknown) =>
    apiError(409, {
      statusCode: 409,
      error: "STOCK_CHANGED",
      message: "The stock changed",
      currentStock,
    });

  it("productStockChangedTo names the stock the product holds now", () => {
    expect(productStockChangedTo(stockChanged(8))).toBe(8);
  });

  it("productStockChangedTo is undefined for anything else — the status decides", () => {
    expect(
      productStockChangedTo(
        apiError(400, { error: "STOCK_CHANGED", currentStock: 8 }),
      ),
    ).toBeUndefined();
    expect(
      productStockChangedTo(apiError(409, { error: "STALE_WRITE" })),
    ).toBeUndefined();
    expect(productStockChangedTo(stockChanged("8"))).toBeUndefined();
  });

  it("placeProductSaveError puts it under the stock field, naming the stock now", () => {
    const setError = jest.fn();

    expect(placeProductSaveError(stockChanged(8), setError)).toBe(true);
    expect(setError).toHaveBeenCalledWith("stock", {
      type: "server",
      message: dict.productForm.errors.stockChanged(8),
    });
  });
});
