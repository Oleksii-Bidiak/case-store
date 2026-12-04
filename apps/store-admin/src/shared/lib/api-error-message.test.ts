import {
  apiErrorBalanceChange,
  apiErrorBlockers,
  apiErrorCode,
  apiErrorCurrentStock,
  apiErrorFieldErrors,
  apiErrorMessage,
  apiErrorRefusedLines,
  apiErrorStatus,
  isStaleWriteError,
} from "./api-error-message";

/**
 * TASK-574: two simultaneous ownership transfers used to answer HTTP 500 — the
 * toast said only «Не вдалося…». The API now answers 409 with a Ukrainian
 * sentence, and every admin call site renders `apiErrorMessage(error) ?? d.…`,
 * so the operator reads what actually happened.
 */
function axiosError(status: number, data: unknown) {
  return { response: { status, data } };
}

describe("apiErrorMessage — translated Prisma failures (TASK-574)", () => {
  it("surfaces the 409 sentence for a unique clash", () => {
    const error = axiosError(409, {
      statusCode: 409,
      error: "UNIQUE_CONSTRAINT_VIOLATION",
      message:
        "Такий запис уже існує або його щойно змінили паралельно. Оновіть сторінку й спробуйте ще раз.",
    });

    expect(apiErrorStatus(error)).toBe(409);
    expect(apiErrorMessage(error)).toMatch(/щойно змінили паралельно/);
  });

  it("surfaces the 404 sentence for a vanished record", () => {
    const error = axiosError(404, {
      statusCode: 404,
      error: "RECORD_NOT_FOUND",
      message: "Запис не знайдено — можливо, його щойно видалили.",
    });

    expect(apiErrorMessage(error)).toBe(
      "Запис не знайдено — можливо, його щойно видалили.",
    );
  });

  it("returns undefined without a message, so the caller's own copy is shown", () => {
    expect(apiErrorMessage(axiosError(500, {}))).toBeUndefined();
  });
});

describe("apiErrorCode — the envelope code, read in one place (TASK-810)", () => {
  it("returns the stable code the API put in `error`", () => {
    expect(
      apiErrorCode(
        axiosError(409, {
          statusCode: 409,
          error: "ORDER_STALE",
          message: "x",
        }),
      ),
    ).toBe("ORDER_STALE");
  });

  it("returns the exception name for an uncoded failure — so it is never proof of a conflict", () => {
    const forbidden = axiosError(403, {
      statusCode: 403,
      error: "Forbidden",
      message: "Missing permission",
    });
    expect(apiErrorCode(forbidden)).toBe("Forbidden");
    expect(apiErrorStatus(forbidden)).toBe(403);
  });

  it("returns undefined for an empty, non-object or missing body", () => {
    expect(apiErrorCode(axiosError(500, {}))).toBeUndefined();
    expect(apiErrorCode(axiosError(500, { error: "" }))).toBeUndefined();
    expect(
      apiErrorCode(axiosError(502, "<html>Bad Gateway</html>")),
    ).toBeUndefined();
    expect(apiErrorCode({})).toBeUndefined();
    expect(apiErrorCode(undefined)).toBeUndefined();
  });
});

/**
 * TASK-1984 (D3): the global ValidationPipe's 400 carries `fieldErrors`. This
 * reader only fetches the raw value off the body; `readFieldErrors` in
 * `form-errors.ts` validates its entries.
 */
describe("apiErrorFieldErrors", () => {
  it("returns the body's fieldErrors value", () => {
    const fieldErrors = [{ field: "email", constraint: "isEmail" }];
    expect(
      apiErrorFieldErrors({ response: { status: 400, data: { fieldErrors } } }),
    ).toBe(fieldErrors);
  });

  it("returns undefined when there is no body or no key", () => {
    expect(apiErrorFieldErrors(new Error("Network Error"))).toBeUndefined();
    expect(
      apiErrorFieldErrors({ response: { data: { message: "x" } } }),
    ).toBeUndefined();
    expect(apiErrorFieldErrors({ response: { data: "text" } })).toBeUndefined();
    expect(apiErrorFieldErrors(undefined)).toBeUndefined();
  });
});

/** TASK-2573: what keeps a product off the storefront, off a 400 PRODUCT_NOT_READY. */
describe("apiErrorBlockers", () => {
  const notReady = (blockers: unknown) =>
    axiosError(400, {
      statusCode: 400,
      error: "PRODUCT_NOT_READY",
      message: "Product is not ready to be shown",
      blockers,
    });

  it("returns the known blocker codes in the server's order", () => {
    expect(apiErrorBlockers(notReady(["price", "photo"]))).toEqual([
      "price",
      "photo",
    ]);
  });

  it("returns undefined for an absent, empty, malformed or unknown list", () => {
    expect(apiErrorBlockers(axiosError(400, { error: "X" }))).toBeUndefined();
    expect(apiErrorBlockers(notReady([]))).toBeUndefined();
    expect(apiErrorBlockers(notReady("photo"))).toBeUndefined();
    expect(apiErrorBlockers(notReady(["photo", "stock"]))).toBeUndefined();
    expect(apiErrorBlockers(new Error("Network Error"))).toBeUndefined();
  });
});

/** TASK-2704: the stock a product holds now, off a 409 STOCK_CHANGED. */
describe("apiErrorCurrentStock", () => {
  const changed = (currentStock: unknown) =>
    axiosError(409, {
      statusCode: 409,
      error: "STOCK_CHANGED",
      message: "The stock changed",
      currentStock,
    });

  it("returns the stock the server named", () => {
    expect(apiErrorCurrentStock(changed(8))).toBe(8);
    expect(apiErrorCurrentStock(changed(0))).toBe(0);
  });

  it("returns undefined for an absent or malformed stock", () => {
    expect(
      apiErrorCurrentStock(axiosError(409, { error: "X" })),
    ).toBeUndefined();
    expect(apiErrorCurrentStock(changed("8"))).toBeUndefined();
    expect(apiErrorCurrentStock(changed(-1))).toBeUndefined();
    expect(apiErrorCurrentStock(changed(1.5))).toBeUndefined();
    expect(apiErrorCurrentStock(new Error("Network Error"))).toBeUndefined();
  });
});

/** TASK-2442: the refused lines of a PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK. */
describe("apiErrorRefusedLines", () => {
  const refused = (lines: unknown) =>
    axiosError(400, {
      statusCode: 400,
      error: "INSUFFICIENT_STOCK",
      message: "m",
      lines,
    });

  it("returns the lines, keeping a valid count only", () => {
    expect(
      apiErrorRefusedLines(
        refused([
          { productId: "p1", name: "A", reason: "UNAVAILABLE" },
          {
            productId: "p2",
            name: "B",
            reason: "INSUFFICIENT_STOCK",
            available: 2,
          },
          {
            productId: "p3",
            name: "C",
            reason: "INSUFFICIENT_STOCK",
            available: -1,
          },
        ]),
      ),
    ).toEqual([
      { productId: "p1", name: "A", reason: "UNAVAILABLE" },
      {
        productId: "p2",
        name: "B",
        reason: "INSUFFICIENT_STOCK",
        available: 2,
      },
      { productId: "p3", name: "C", reason: "INSUFFICIENT_STOCK" },
    ]);
  });

  it("drops malformed entries and returns undefined when none is left", () => {
    expect(
      apiErrorRefusedLines(
        refused([{ productId: 1, reason: "UNAVAILABLE" }, { reason: "GONE" }]),
      ),
    ).toBeUndefined();
    expect(apiErrorRefusedLines(refused("p1"))).toBeUndefined();
    expect(
      apiErrorRefusedLines(axiosError(400, { error: "X" })),
    ).toBeUndefined();
    expect(apiErrorRefusedLines(new Error("Network Error"))).toBeUndefined();
  });
});

describe("apiErrorBalanceChange (TASK-2375)", () => {
  const unconfirmed = (balanceChange: unknown) =>
    axiosError(409, {
      statusCode: 409,
      error: "ORDER_BALANCE_CHANGE_UNCONFIRMED",
      message: "m",
      balanceChange,
    });
  const valid = {
    totalBeforeKop: 29_900,
    totalAfterKop: 44_900,
    balanceBeforeKop: 0,
    balanceAfterKop: -15_000,
  };

  it("returns the four numbers, negatives included", () => {
    expect(apiErrorBalanceChange(unconfirmed(valid))).toEqual(valid);
  });

  it("drops extra keys the body may carry", () => {
    expect(
      apiErrorBalanceChange(unconfirmed({ ...valid, extra: "x" })),
    ).toEqual(valid);
  });

  it("is undefined when any number is missing or not a whole kopeck count", () => {
    expect(
      apiErrorBalanceChange(
        unconfirmed({ ...valid, balanceAfterKop: undefined }),
      ),
    ).toBeUndefined();
    expect(
      apiErrorBalanceChange(unconfirmed({ ...valid, totalAfterKop: 1.5 })),
    ).toBeUndefined();
    expect(
      apiErrorBalanceChange(unconfirmed({ ...valid, totalBeforeKop: "299" })),
    ).toBeUndefined();
    expect(apiErrorBalanceChange(unconfirmed(null))).toBeUndefined();
    expect(apiErrorBalanceChange(axiosError(409, { error: "X" }))).toBe(
      undefined,
    );
    expect(apiErrorBalanceChange(new Error("Network Error"))).toBeUndefined();
  });
});

describe("isStaleWriteError (TASK-2537)", () => {
  it("is true for a 409 carrying STALE_WRITE or ORDER_STALE", () => {
    expect(isStaleWriteError(axiosError(409, { error: "STALE_WRITE" }))).toBe(
      true,
    );
    expect(isStaleWriteError(axiosError(409, { error: "ORDER_STALE" }))).toBe(
      true,
    );
  });

  it("is false for another 409 code, the code on another status, or no response", () => {
    expect(isStaleWriteError(axiosError(409, { error: "Conflict" }))).toBe(
      false,
    );
    expect(isStaleWriteError(axiosError(409, { error: "SLUG_TAKEN" }))).toBe(
      false,
    );
    // The status decides, the code only refines (TASK-622).
    expect(isStaleWriteError(axiosError(400, { error: "STALE_WRITE" }))).toBe(
      false,
    );
    expect(isStaleWriteError(axiosError(500, { error: "ORDER_STALE" }))).toBe(
      false,
    );
    expect(isStaleWriteError(new Error("Network Error"))).toBe(false);
    expect(isStaleWriteError(undefined)).toBe(false);
  });
});
