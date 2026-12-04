import { http, HttpResponse, delay } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  renderWithProviders,
  screen,
  waitFor,
  within,
  userEvent,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { AuthProvider } from "@/entities/session";
import {
  api,
  clearSessionMarker,
  markSessionActive,
  setAccessToken,
} from "@/shared/api";
import {
  makeCart,
  makeCity,
  makeDeliveryMethods,
  makeOrder,
  makePickupPoint,
  makeUser,
  makeWarehouse,
} from "@/shared/test/msw-handlers";
import { getGetDeliveryMethodsQueryKey } from "@/entities/delivery";
import { dict } from "@/shared/config";
import { CheckoutView } from "./checkout-view";

// next/navigation is not available under jsdom — mock the router. Names are
// `mock`-prefixed so jest allows them inside the hoisted factory.
const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  useSearchParams: () => ({ get: () => null }),
  usePathname: () => "/checkout",
}));

const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

/** Populated cart + a blank profile so the form starts empty for typing tests. */
function setupBlankProfile() {
  server.use(
    http.get("*/api/cart", () => HttpResponse.json(makeCart())),
    http.get("*/api/users/me", () =>
      HttpResponse.json(makeUser({ firstName: "", lastName: "", phone: "" })),
    ),
  );
}

/** The city and branch the default MSW directory answers with. */
const NP_CITY = makeCity().name;
const NP_WAREHOUSE = makeWarehouse().description;

/** Name and phone — the recipient half of step 1, the same for every method. */
async function fillRecipient(
  user: ReturnType<typeof userEvent.setup>,
  overrides: Partial<{
    firstName: string;
    lastName: string;
    phone: string;
  }> = {},
) {
  const v = {
    firstName: "Олег",
    lastName: "Коваль",
    phone: "501234567",
    ...overrides,
  };
  await user.type(
    screen.getByLabelText(dict.checkout.fields.firstName),
    v.firstName,
  );
  await user.type(
    screen.getByLabelText(dict.checkout.fields.lastName),
    v.lastName,
  );
  await user.type(screen.getByLabelText(dict.checkout.fields.phone), v.phone);
}

/** Fill all required delivery (step-1) fields for Nova Poshta — the default
 *  method. The city and the branch are PICKED from the directory: since
 *  TASK-646 a typed city is refused (the server needs the NP ref). City first,
 *  because editing the city clears the dependent warehouse field. */
async function fillDelivery(
  user: ReturnType<typeof userEvent.setup>,
  overrides: Partial<{
    firstName: string;
    lastName: string;
    phone: string;
  }> = {},
) {
  await fillRecipient(user, overrides);
  await user.type(screen.getByLabelText(dict.checkout.fields.city), "Київ");
  await user.click(await screen.findByText(NP_CITY));
  await user.type(
    screen.getByLabelText(dict.checkout.delivery.npWarehouseLabel),
    "1",
  );
  await user.click(await screen.findByText(NP_WAREHOUSE));
}

/** Tick the offer + privacy consent the confirm step requires (TASK-882). */
async function acceptConsent(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("checkbox", { name: dict.checkout.consent.prefix }),
  );
}

/** A visitor with no session — the shopper TASK-338 exists to serve. */
const guest = {
  auth: { isAuthenticated: false, isInitializing: false },
} as const;

describe("CheckoutView", () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockPush.mockClear();
    delete process.env.NEXT_PUBLIC_PAYMENT_METHODS;
  });

  it("redirects to the cart when the authenticated user's cart is empty", async () => {
    server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart([]))));

    renderWithProviders(<CheckoutView />, authed);

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/cart"));
  });

  it("renders the checkout form for an authenticated user with a populated cart", async () => {
    server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));

    renderWithProviders(<CheckoutView />, authed);

    expect(
      await screen.findByRole("heading", { name: dict.checkout.title }),
    ).toBeInTheDocument();
    // Step 1 shows "Далі" — the order-placing submit only appears on the review step.
    expect(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.checkout.placeOrder }),
    ).not.toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // TASK-119 regression: the backend empties the cart on order creation. The
  // post-order cart refetch must NOT trigger the empty-cart guard's
  // `router.replace("/cart")` and overwrite the push to the confirmation page.
  it("pushes to the confirmation page on success and does not redirect to /cart when the cart empties", async () => {
    let orderPlaced = false;
    server.use(
      // Empty profile → prefill resets fields to "" so the user types fresh.
      http.get("*/api/users/me", () =>
        HttpResponse.json(makeUser({ firstName: "", lastName: "", phone: "" })),
      ),
      http.get("*/api/cart", () =>
        HttpResponse.json(orderPlaced ? makeCart([]) : makeCart()),
      ),
      http.post("*/api/orders", () => {
        orderPlaced = true;
        return HttpResponse.json({ data: { id: "order-1" } }, { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // PhoneInput already shows the `+380` prefix; the helper types the 9-digit
    // local part, then picks the city and branch from the NP directory.
    await fillDelivery(user);

    // Advance to the review step, then place the order from there (TASK-146).
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
    await acceptConsent(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    );

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/orders/order-1/confirmation"),
    );

    // Let the post-order cart refetch (now empty) and its effect flush, then
    // assert the empty-cart guard never fired.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockReplace).not.toHaveBeenCalledWith("/cart");
  });

  // TASK-135 — profile prefill for logged-in users.
  it("pre-populates firstName, lastName, and phone from the profile", async () => {
    server.use(
      http.get("*/api/cart", () => HttpResponse.json(makeCart())),
      http.get("*/api/users/me", () => HttpResponse.json(makeUser())),
    );

    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    await waitFor(() =>
      expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
        "Олег",
      ),
    );
    expect(screen.getByLabelText(dict.checkout.fields.lastName)).toHaveValue(
      "Коваль",
    );
    // The masked phone field shows the formatted value.
    expect(screen.getByLabelText(dict.checkout.fields.phone)).toHaveValue(
      "+380 50 123 4567",
    );
  });

  it("leaves city and deliveryAddress empty when the profile has no address data", async () => {
    server.use(
      http.get("*/api/cart", () => HttpResponse.json(makeCart())),
      http.get("*/api/users/me", () => HttpResponse.json(makeUser())),
    );

    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Wait for the prefill to run, then assert the address fields stay empty.
    await waitFor(() =>
      expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
        "Олег",
      ),
    );
    expect(screen.getByLabelText(dict.checkout.fields.city)).toHaveValue("");
    expect(
      screen.getByLabelText(dict.checkout.delivery.npWarehouseLabel),
    ).toHaveValue("");
  });

  it("does not overwrite a field the user has already typed when the profile loads", async () => {
    // Gate the profile response so it resolves strictly AFTER the user types.
    let resolveProfile!: () => void;
    const profileGate = new Promise<void>((resolve) => {
      resolveProfile = resolve;
    });
    server.use(
      http.get("*/api/cart", () => HttpResponse.json(makeCart())),
      http.get("*/api/users/me", async () => {
        await profileGate;
        await delay(0);
        return HttpResponse.json(makeUser());
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Type before the profile resolves.
    await user.type(
      screen.getByLabelText(dict.checkout.fields.firstName),
      "Тарас",
    );

    // Now let the profile load.
    resolveProfile();

    // Phone was not touched, so the prefill seeds it — proof the reset ran.
    await waitFor(() =>
      expect(screen.getByLabelText(dict.checkout.fields.phone)).toHaveValue(
        "+380 50 123 4567",
      ),
    );

    // The user's in-progress firstName edit is preserved (keepDirtyValues).
    expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
      "Тарас",
    );
  });

  it("handles a profile with a null phone gracefully — phone field shows just the prefix", async () => {
    server.use(
      http.get("*/api/cart", () => HttpResponse.json(makeCart())),
      http.get("*/api/users/me", () =>
        HttpResponse.json(makeUser({ phone: null })),
      ),
    );

    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Wait for the prefill (name arrives), then assert the phone mask prefix.
    await waitFor(() =>
      expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
        "Олег",
      ),
    );
    expect(screen.getByLabelText(dict.checkout.fields.phone)).toHaveValue(
      "+380",
    );
  });

  // ── TASK-146: multi-step flow ──────────────────────────────────────────────

  it("puts the step's one primary in the mobile «До сплати» bar with the summary's total, and the trust strip under the summary (TASK-864)", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    // Step 1: exactly one «Далі», and it rides in the bar — the bar
    // dissolves from md up (`md:contents`), so there is never a second copy.
    const next = screen.getAllByRole("button", {
      name: dict.checkout.nextStep,
    });
    expect(next).toHaveLength(1);
    const bar = screen.getByTestId("mobile-pay-bar");
    expect(bar).toContainElement(next[0]);
    expect(bar).toHaveClass("fixed", "bottom-0", "md:contents");
    // The bar's amount is the summary's «До сплати», not a second sum.
    await waitFor(() => {
      const amounts = screen
        .getAllByText(dict.checkout.totalLine)
        .map((label) => label.parentElement?.textContent?.replace(/\s/g, ""));
      expect(amounts).toHaveLength(2);
      expect(new Set(amounts).size).toBe(1);
    });

    expect(
      screen.getByRole("list", { name: dict.trust.orderAria }),
    ).toBeInTheDocument();

    // Step 2: the confirm moves into the bar; «Назад» stays in the flow.
    await fillDelivery(user);
    await user.click(next[0]);
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
    const reviewBar = screen.getByTestId("mobile-pay-bar");
    expect(reviewBar).toContainElement(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    );
    expect(reviewBar).not.toContainElement(
      screen.getByRole("button", { name: dict.checkout.prevStep }),
    );
  });

  // TASK-2054 (owner decision B-13): «До сплати» leaves Nova Poshta out — it is
  // paid at the branch — and the mobile bar must not let it pass for the bill.
  it("tells the mobile bar that Nova Poshta is paid at the branch on top of «До сплати»", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await fillDelivery(user);

    const bar = screen.getByTestId("mobile-pay-bar");
    await waitFor(() =>
      expect(bar).toHaveTextContent(dict.checkout.delivery.payBarNpAtBranch),
    );
    expect(bar).not.toHaveTextContent(
      dict.checkout.delivery.payBarWithoutShipping,
    );
  });

  it("shows 'Далі' on step 1 and 'Підтвердити замовлення' only on step 2", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Step 1
    expect(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.checkout.placeOrder }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.checkout.prevStep }),
    ).not.toBeInTheDocument();

    await fillDelivery(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );

    // Step 2
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
    expect(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: dict.checkout.prevStep }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.checkout.nextStep }),
    ).not.toBeInTheDocument();
  });

  it("does not advance to step 2 when delivery fields are invalid", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Click "Далі" without filling anything.
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );

    // Still on step 1: the review heading never appears and an error is shown.
    expect(
      await screen.findByText(dict.checkout.validation.firstName),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.checkout.placeOrder }),
    ).not.toBeInTheDocument();
  });

  it("returns to step 1 when 'Назад' is clicked on step 2", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });
    await fillDelivery(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });

    await user.click(
      screen.getByRole("button", { name: dict.checkout.prevStep }),
    );

    // Back on step 1: the address form is visible again with the entered value.
    expect(
      await screen.findByRole("button", { name: dict.checkout.nextStep }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
      "Олег",
    );
  });

  it("step indicator reflects the current step via aria-current", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    // Step 1 active initially.
    let current = document.querySelector('[aria-current="step"]');
    expect(current).toHaveTextContent("1");

    await fillDelivery(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });

    // Step 2 active after advancing.
    current = document.querySelector('[aria-current="step"]');
    expect(current).not.toHaveTextContent("1");
  });

  it("review step shows the delivery data entered on step 1", async () => {
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });
    await fillDelivery(user, {
      firstName: "Тарас",
      lastName: "Шевченко",
    });
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );

    const review = (
      await screen.findByRole("heading", { name: dict.checkout.reviewHeading })
    ).closest("section") as HTMLElement;
    expect(review).toHaveTextContent("Тарас Шевченко");
    expect(review).toHaveTextContent(NP_CITY);
    expect(review).toHaveTextContent(NP_WAREHOUSE);
  });

  // ── TASK-882: complete read-back + the offer consent ──────────────────────
  describe("review step and consent (TASK-882)", () => {
    async function toReview(user: ReturnType<typeof userEvent.setup>) {
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );
      return (
        await screen.findByRole("heading", {
          name: dict.checkout.reviewHeading,
        })
      ).closest("section") as HTMLElement;
    }

    it("reads back a guest's email, one delivery row and the chosen payment method", async () => {
      server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, guest);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.type(
        screen.getByLabelText(dict.checkout.guest.emailLabel),
        "olena@example.com",
      );
      await fillDelivery(user);
      const review = await toReview(user);

      expect(review).toHaveTextContent(dict.checkout.review.email);
      expect(review).toHaveTextContent("olena@example.com");
      // TASK-646: the method, then the place under a label that fits it.
      expect(review).toHaveTextContent(
        `${dict.checkout.delivery.reviewMethod}${dict.checkout.delivery.short.NOVA_POSHTA}`,
      );
      expect(review).toHaveTextContent(
        `${dict.checkout.delivery.reviewWarehouse}${NP_CITY}, ${NP_WAREHOUSE}`,
      );
      expect(review).toHaveTextContent(
        `${dict.checkout.review.payment}${dict.checkout.payment.onDeliveryTitle}`,
      );
    });

    it("names the online method a signed-in shopper picked, and shows them no email row", async () => {
      process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await fillDelivery(user);
      await user.click(
        await screen.findByRole("radio", {
          name: new RegExp(dict.checkout.payment.onlineTitle),
        }),
      );
      const review = await toReview(user);

      expect(review).toHaveTextContent(
        `${dict.checkout.review.payment}${dict.checkout.payment.onlineTitle}`,
      );
      expect(review).not.toHaveTextContent(dict.checkout.review.email);
    });

    it("links the offer and the privacy policy in a new tab", async () => {
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await fillDelivery(user);
      await toReview(user);

      const offer = screen.getByRole("link", {
        name: new RegExp(dict.checkout.consent.offerLink),
      });
      const privacy = screen.getByRole("link", {
        name: new RegExp(dict.checkout.consent.privacyLink),
      });
      expect(offer).toHaveAttribute("href", "/legal/offer");
      expect(privacy).toHaveAttribute("href", "/legal/privacy-policy");
      for (const link of [offer, privacy]) {
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noopener noreferrer");
      }
      const box = screen.getByRole("checkbox", {
        name: dict.checkout.consent.prefix,
      });
      expect(box).not.toBeChecked();
      expect(box).toHaveAccessibleDescription(
        new RegExp(dict.checkout.consent.offerLink),
      );
    });

    it("blocks the confirm with a visible message — not a disabled button — until the consent is ticked", async () => {
      setupBlankProfile();
      let orderCalls = 0;
      server.use(
        http.post("*/api/orders", () => {
          orderCalls += 1;
          return HttpResponse.json(makeOrder(), { status: 201 });
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await fillDelivery(user);
      await toReview(user);

      const confirm = screen.getByRole("button", {
        name: dict.checkout.placeOrder,
      });
      expect(confirm).toBeEnabled();
      expect(
        screen.queryByText(dict.checkout.consent.required),
      ).not.toBeInTheDocument();

      await user.click(confirm);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(dict.checkout.consent.required);
      const box = screen.getByRole("checkbox", {
        name: dict.checkout.consent.prefix,
      });
      expect(box).toHaveAttribute("aria-invalid", "true");
      expect(box).toHaveAccessibleDescription(
        new RegExp(dict.checkout.consent.required),
      );
      expect(box).toHaveFocus();
      expect(orderCalls).toBe(0);

      // Ticking clears the message; the next press places the order.
      await user.click(box);
      expect(
        screen.queryByText(dict.checkout.consent.required),
      ).not.toBeInTheDocument();
      expect(box).not.toHaveAttribute("aria-invalid");
      await user.click(confirm);
      await waitFor(() => expect(orderCalls).toBe(1));
    });
  });

  // ── TASK-407: validation timing, phone rule, breadcrumbs ───────────────────
  describe("validation timing", () => {
    it("says nothing before the first «Далі» — errors are not the greeting", async () => {
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });

      // Touch a required field and leave it empty; blur alone must stay quiet.
      await user.click(screen.getByLabelText(dict.checkout.fields.firstName));
      await user.tab();

      expect(
        screen.queryByText(dict.checkout.validation.firstName),
      ).not.toBeInTheDocument();
    });

    it("clears an error as soon as the field is fixed, without a second «Далі»", async () => {
      // The regression this test exists for: step 1 ran through a manual
      // `trigger()`, which does not arm RHF's `reValidateMode`. A shopper who
      // pressed «Далі», then filled the field in, kept staring at the same red
      // sentence until they pressed «Далі» again.
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );

      expect(
        await screen.findByText(dict.checkout.validation.firstName),
      ).toBeInTheDocument();

      await user.type(
        screen.getByLabelText(dict.checkout.fields.firstName),
        "Олег",
      );

      await waitFor(() =>
        expect(
          screen.queryByText(dict.checkout.validation.firstName),
        ).not.toBeInTheDocument(),
      );
    });

    it("reports a bad phone in Ukrainian, not as the English «Required»", async () => {
      // `CHECKOUT_DEFAULT_VALUES` had no `phone` key, so an untouched field was
      // `undefined` and zod answered with its own English default.
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );

      expect(
        await screen.findByText(dict.checkout.validation.phone),
      ).toBeInTheDocument();
      expect(screen.queryByText("Required")).not.toBeInTheDocument();
    });

    it("refuses a half-typed phone number that the old mask-shaped rule accepted", async () => {
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      // Six local digits: the mask renders "+380 50 123", which is 11 characters
      // of `[\d\s()-]` and therefore passed the rule this replaced.
      await fillDelivery(user, { phone: "501234" });
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );

      expect(
        await screen.findByText(dict.checkout.validation.phone),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
      ).not.toBeInTheDocument();
    });
  });

  it("offers a way back to the cart from the checkout", async () => {
    setupBlankProfile();
    renderWithProviders(<CheckoutView />, authed);

    await screen.findByRole("heading", { name: dict.checkout.title });

    const crumbs = screen.getByRole("navigation", {
      name: dict.product.breadcrumbAria,
    });
    expect(crumbs).toHaveTextContent(dict.checkout.breadcrumb);
    expect(
      within(crumbs).getByRole("link", { name: dict.checkout.breadcrumbCart }),
    ).toHaveAttribute("href", "/cart");
  });

  // ── TASK-261: begin_checkout analytics ─────────────────────────────────────
  describe("begin_checkout analytics", () => {
    afterEach(() => {
      delete window.umami;
    });

    it("reports begin_checkout once with the cart item count after the cart loads", async () => {
      const track = jest.fn();
      window.umami = { track };
      server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));

      renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await waitFor(() =>
        expect(track).toHaveBeenCalledWith("begin_checkout", { itemCount: 1 }),
      );
      expect(
        track.mock.calls.filter(([name]) => name === "begin_checkout"),
      ).toHaveLength(1);
    });

    // Since TASK-338 a guest is a real checkout participant, not a visitor about
    // to be bounced to login — so their funnel entry counts like anyone else's.
    it("reports begin_checkout for a guest too", async () => {
      const track = jest.fn();
      window.umami = { track };
      server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));

      renderWithProviders(<CheckoutView />, guest);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await waitFor(() =>
        expect(track).toHaveBeenCalledWith("begin_checkout", { itemCount: 1 }),
      );
    });
  });

  // ── TASK-338: checkout without an account ──────────────────────────────────
  describe("guest checkout", () => {
    it("renders the form for a guest instead of redirecting to login", async () => {
      // The barrier this replaces made the storefront's own "замовлення без
      // реєстрації" promise (plan 102 §5) untrue for as long as it stood.
      server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));

      renderWithProviders(<CheckoutView />, guest);

      expect(
        await screen.findByRole("heading", { name: dict.checkout.title }),
      ).toBeInTheDocument();
      expect(mockReplace).not.toHaveBeenCalledWith("/login?redirect=/checkout");
      expect(
        screen.getByLabelText(dict.checkout.guest.emailLabel),
      ).toBeInTheDocument();
    });

    it("does not ask a signed-in shopper for contact details", async () => {
      // Their account is the source of truth and the backend ignores a contact
      // block from an authenticated caller, so the field would be theatre.
      server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));

      renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      expect(
        screen.queryByLabelText(dict.checkout.guest.emailLabel),
      ).not.toBeInTheDocument();
    });

    it("will not advance a guest past step 1 without an email", async () => {
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, guest);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await fillDelivery(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );

      expect(
        await screen.findByText(dict.checkout.guest.validationEmailRequired),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
      ).not.toBeInTheDocument();
    });

    it("lets a guest complete the order and sends the contact block", async () => {
      let body: { contact?: Record<string, string> } | null = null;
      server.use(
        http.get("*/api/cart", () => HttpResponse.json(makeCart())),
        http.post("*/api/orders", async ({ request }) => {
          body = (await request.json()) as typeof body;
          return HttpResponse.json(makeOrder({ userId: null }), {
            status: 201,
          });
        }),
      );

      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, guest);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.type(
        screen.getByLabelText(dict.checkout.guest.emailLabel),
        "olena@example.com",
      );
      await fillDelivery(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );
      await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
      await acceptConsent(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.placeOrder }),
      );

      // The order really was placed as a guest, contact and all.
      await waitFor(() => expect(body).not.toBeNull());
      expect(body!.contact).toEqual({
        email: "olena@example.com",
        phone: "+380 50 123 4567",
        name: "Олег Коваль",
        // TASK-2010: always a JSON boolean for a guest — off unless ticked.
        createAccount: false,
      });

      // And they are shown the outcome in place: /orders/[id]/confirmation reads
      // an endpoint behind a JWT, so pushing a guest there would show them a
      // login wall seconds after they ordered.
      expect(
        await screen.findByRole("heading", {
          name: dict.checkout.guest.successHeading,
        }),
      ).toBeInTheDocument();
      expect(mockPush).not.toHaveBeenCalled();
      // The account offer comes after the order, never in front of it.
      expect(
        screen.getByRole("link", {
          name: dict.checkout.guest.accountOfferCta,
        }),
      ).toHaveAttribute("href", "/register");

      // TASK-407: the stepper promises three steps, and this screen IS the
      // third one — it used to freeze on step 2 while the order already existed.
      const current = document.querySelector('[aria-current="step"]');
      expect(current).toHaveTextContent("3");
      expect(current?.closest("li")).toHaveTextContent(
        dict.checkout.stepConfirm,
      );
      // TASK-1098: «Готово», not a second «Підтвердження».
      expect(current?.closest("li")).toHaveTextContent("Готово");
    });
  });

  // ── TASK-330-B: the payment choice has to reach the API ────────────────────
  describe("payment method", () => {
    /** Fill step 1 as a signed-in shopper and place the order. */
    async function placeOrder(user: ReturnType<typeof userEvent.setup>) {
      await screen.findByRole("heading", { name: dict.checkout.title });
      await fillDelivery(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );
      await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
      await acceptConsent(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.placeOrder }),
      );
    }

    it("opens a real payment attempt and hands the browser off when card is chosen", async () => {
      process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
      const submit = jest
        .spyOn(HTMLFormElement.prototype, "submit")
        .mockImplementation(() => {});
      let checkoutCalls = 0;
      let orderBody: Record<string, unknown> | null = null;

      setupBlankProfile();
      server.use(
        http.post("*/api/orders", async ({ request }) => {
          orderBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(makeOrder(), { status: 201 });
        }),
        http.post("*/api/payments/orders/:orderId/checkout", () => {
          checkoutCalls += 1;
          return HttpResponse.json(
            {
              data: {
                paymentId: "payment-1",
                url: "https://provider.example/checkout",
                method: "POST",
                fields: { data: "BASE64", signature: "SIG" },
              },
            },
            { status: 201 },
          );
        }),
      );

      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.click(screen.getByRole("radio", { name: /Картка онлайн/ }));
      await placeOrder(user);

      // This is the whole point of the task: the chosen method reached the API,
      // twice. On the create call as `paymentMethod` — without it the server
      // stores ON_DELIVERY and never starts the stock reservation (TASK-650) —
      // and as the payment-attempt call that opens the provider handoff.
      await waitFor(() => expect(checkoutCalls).toBe(1));
      expect(orderBody).toMatchObject({ paymentMethod: "ONLINE" });
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

      const form = document.querySelector(
        'form[action="https://provider.example/checkout"]',
      );
      expect(form).not.toBeNull();
      // Fields come from the response; the storefront invents none of them.
      expect(
        Array.from(form!.querySelectorAll("input")).map((i) => [
          i.name,
          i.value,
        ]),
      ).toEqual([
        ["data", "BASE64"],
        ["signature", "SIG"],
      ]);

      submit.mockRestore();
    });

    it("does not touch the payment endpoint for cash on delivery", async () => {
      process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
      let checkoutCalls = 0;
      let orderBody: Record<string, unknown> | null = null;

      setupBlankProfile();
      server.use(
        http.post("*/api/orders", async ({ request }) => {
          orderBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(makeOrder(), { status: 201 });
        }),
        http.post("*/api/payments/orders/:orderId/checkout", () => {
          checkoutCalls += 1;
          return HttpResponse.json({ data: {} }, { status: 201 });
        }),
      );

      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);
      await placeOrder(user);

      await waitFor(() =>
        expect(mockPush).toHaveBeenCalledWith("/orders/order-1/confirmation"),
      );
      expect(checkoutCalls).toBe(0);
      expect(orderBody).toMatchObject({ paymentMethod: "ON_DELIVERY" });
    });

    it("lands on the order page — never a success claim — when the handoff fails", async () => {
      process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
      setupBlankProfile();
      server.use(
        http.post("*/api/orders", () =>
          HttpResponse.json(makeOrder(), { status: 201 }),
        ),
        // 503: the provider has no credentials configured.
        http.post("*/api/payments/orders/:orderId/checkout", () =>
          HttpResponse.json({ message: "unavailable" }, { status: 503 }),
        ),
      );

      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);

      await screen.findByRole("heading", { name: dict.checkout.title });
      await user.click(screen.getByRole("radio", { name: /Картка онлайн/ }));
      await placeOrder(user);

      // The order exists and is unpaid. The shopper is taken to the page that
      // shows the server's real payment status, with the reason the payment
      // did not start (TASK-2082: `?payment=handoff-failed`).
      await waitFor(() =>
        expect(mockPush).toHaveBeenCalledWith(
          "/orders/order-1/confirmation?payment=handoff-failed",
        ),
      );
    });
  });
});

// ── TASK-646 / TASK-1097: the delivery method on step 1 ──────────────────────
describe("CheckoutView — delivery method (TASK-646)", () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockPush.mockClear();
    delete process.env.NEXT_PUBLIC_PAYMENT_METHODS;
  });

  /** The shop's delivery offer for this test. */
  function offer(overrides: Parameters<typeof makeDeliveryMethods>[0] = {}) {
    server.use(
      http.get("*/api/delivery/methods", () =>
        HttpResponse.json({ data: makeDeliveryMethods(overrides) }),
      ),
    );
  }

  /** Capture the create-order body. */
  function captureOrder() {
    const captured: { body: Record<string, unknown> | null } = { body: null };
    server.use(
      http.post("*/api/orders", async ({ request }) => {
        captured.body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeOrder(), { status: 201 });
      }),
    );
    return captured;
  }

  async function placeOrder(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
    await user.click(
      screen.getByRole("checkbox", { name: dict.checkout.consent.prefix }),
    );
    await user.click(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    );
  }

  const methodRadio = (title: string | RegExp) =>
    screen.getByRole("radio", {
      name: typeof title === "string" ? new RegExp(title) : title,
    });

  const summary = () =>
    screen
      .getByRole("heading", { name: dict.checkout.summaryHeading })
      .closest("div") as HTMLElement;

  it("offers every method in a labelled radiogroup, Nova Poshta first and preselected", async () => {
    setupBlankProfile();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    const group = screen.getByRole("radiogroup", {
      name: dict.checkout.delivery.methodHeading,
    });
    expect(within(group).getAllByRole("radio")).toHaveLength(4);
    expect(
      methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA),
    ).toBeChecked();
    // Each says what it costs before it is chosen.
    expect(
      methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA),
    ).toHaveAccessibleDescription(dict.checkout.delivery.npTariff);
    // `formatMoney` groups with a non-breaking space — `\s` matches it.
    expect(methodRadio("Кур'єр · Київ")).toHaveAccessibleDescription(
      /^150\s₴ · безкоштовно від 2\s000\s₴$/,
    );
    expect(
      methodRadio(dict.checkout.delivery.titles.PICKUP),
    ).toHaveAccessibleDescription(dict.checkout.delivery.free);
    expect(
      methodRadio(dict.checkout.delivery.titles.OTHER),
    ).toHaveAccessibleDescription(dict.checkout.delivery.operatorQuotes);
  });

  it("draws no method choice when the shop offers one method, but names it on top (#np-only, TASK-1998)", async () => {
    offer({ methods: ["NOVA_POSHTA"] });
    setupBlankProfile();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    expect(
      screen.queryByRole("radiogroup", {
        name: dict.checkout.delivery.methodHeading,
      }),
    ).toBeNull();
    // The shopper is still told how the parcel travels — above the fields.
    const heading = screen.getByRole("heading", {
      level: 2,
      name: dict.checkout.delivery.titles.NOVA_POSHTA,
    });
    expect(
      heading.compareDocumentPosition(
        screen.getByLabelText(dict.checkout.fields.firstName),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Straight to the fields.
    expect(
      screen.getByLabelText(dict.checkout.delivery.npWarehouseLabel),
    ).toBeInTheDocument();
  });

  it("selects the first offered method when Nova Poshta is switched off", async () => {
    offer({ methods: ["PICKUP", "OTHER"] });
    setupBlankProfile();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    expect(methodRadio(dict.checkout.delivery.titles.PICKUP)).toBeChecked();
    expect(
      screen.getByRole("radiogroup", {
        name: dict.checkout.delivery.pickupGroupAria,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(dict.checkout.fields.city)).toBeNull();
  });

  it("pickup: the single point is preselected, free in the summary, and its id travels", async () => {
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
    expect(
      await screen.findByRole("radio", { name: /Магазин на Хрещатику/ }),
    ).toBeChecked();
    expect(summary()).toHaveTextContent(
      `${dict.checkout.delivery.summaryLine(dict.checkout.delivery.short.PICKUP)}${dict.checkout.delivery.free}`,
    );

    await fillRecipient(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    const review = (
      await screen.findByRole("heading", { name: dict.checkout.reviewHeading })
    ).closest("section") as HTMLElement;
    expect(review).toHaveTextContent(
      `${dict.checkout.delivery.reviewPickup}Магазин на Хрещатику, вул. Хрещатик, 22`,
    );
    expect(review).toHaveTextContent(
      `${dict.checkout.delivery.reviewCost}${dict.checkout.delivery.free}`,
    );
    await user.click(
      screen.getByRole("button", { name: dict.checkout.prevStep }),
    );
    await screen.findByRole("button", { name: dict.checkout.nextStep });
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "PICKUP",
      pickupPointId: "pp-1",
      shippingAddress: { city: "Київ", address1: "вул. Хрещатик, 22" },
    });
  });

  it("pickup: of several points none is preselected — the shopper must choose, and the choice holds (TASK-1997)", async () => {
    offer({
      pickupPoints: [
        makePickupPoint(),
        makePickupPoint({
          id: "pp-2",
          name: "Магазин на Оболоні",
          address: "просп. Оболонський, 1",
        }),
      ],
    });
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
    // A guessed point could send the shopper to the wrong shop: nothing is
    // chosen until they choose. The cards still show the city first.
    const first = await screen.findByRole("radio", {
      name: /Магазин на Хрещатику/,
    });
    expect(first).not.toBeChecked();
    expect(
      screen.getByRole("radio", { name: /Магазин на Оболоні/ }),
    ).not.toBeChecked();
    expect(screen.getByText("Київ, вул. Хрещатик, 22")).toBeVisible();
    const group = screen.getByRole("radiogroup", {
      name: dict.checkout.delivery.pickupGroupAria,
    });
    expect(group).toHaveAttribute("aria-required", "true");
    // Not scolded before trying.
    expect(
      screen.queryByText(dict.checkout.delivery.validation.pickupPoint),
    ).toBeNull();

    // Moving on without a point is blocked, the reason under the field.
    await fillRecipient(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    expect(
      await screen.findByText(dict.checkout.delivery.validation.pickupPoint),
    ).toBeVisible();
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(group).toHaveAccessibleDescription(
      dict.checkout.delivery.validation.pickupPoint,
    );
    await waitFor(() => expect(first).toHaveFocus());
    expect(
      screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
    ).toBeNull();
    expect(order.body).toBeNull();

    // A chosen point that is still offered survives a detour to another method.
    await user.click(screen.getByRole("radio", { name: /Магазин на Оболоні/ }));
    await user.click(methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA));
    await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
    expect(
      await screen.findByRole("radio", { name: /Магазин на Оболоні/ }),
    ).toBeChecked();
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "PICKUP",
      pickupPointId: "pp-2",
      shippingAddress: { city: "Київ", address1: "просп. Оболонський, 1" },
    });
  });

  it("a refused order returns to step 1 with the reason on top, and the offer is refetched (#error)", async () => {
    const refusal =
      "Кур’єрська доставка зараз недоступна — оберіть інший спосіб доставки";
    // The shop switched the courier off while the shopper was on the page; the
    // API learns it at the order, and says so from then on.
    let switchedOff = false;
    let fetchesAfterRefusal = 0;
    server.use(
      http.get("*/api/delivery/methods", () => {
        if (switchedOff) fetchesAfterRefusal += 1;
        return HttpResponse.json({
          data: makeDeliveryMethods(
            switchedOff ? { methods: ["NOVA_POSHTA", "PICKUP"] } : {},
          ),
        });
      }),
      http.post("*/api/orders", () => {
        switchedOff = true;
        return HttpResponse.json(
          {
            statusCode: 400,
            error: "DELIVERY_METHOD_UNAVAILABLE",
            message: refusal,
          },
          { status: 400 },
        );
      }),
    );
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await user.click(methodRadio("Кур'єр · Київ"));
    await fillRecipient(user);
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierStreet),
      "вул. Дерибасівська",
    );
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierHouse),
      "10",
    );
    await placeOrder(user);

    // Back on step 1 — the only place the delivery can be changed.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      `${dict.checkout.orderErrorTitle}${refusal}`,
    );
    expect(
      screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
    ).toBeNull();
    await waitFor(() => expect(alert).toHaveFocus());
    // Above the method card, not under it.
    const group = screen.getByRole("radiogroup", {
      name: dict.checkout.delivery.methodHeading,
    });
    expect(
      alert.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // The offer is fetched again: the courier is gone, the first method holds.
    await waitFor(() => expect(fetchesAfterRefusal).toBeGreaterThan(0));
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: /Кур'єр/ })).toBeNull(),
    );
    expect(
      methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA),
    ).toBeChecked();

    // Moving on drops the refusal — it must not greet the shopper again.
    await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });
    await user.click(
      screen.getByRole("button", { name: dict.checkout.prevStep }),
    );
    await screen.findByRole("button", { name: dict.checkout.nextStep });
    expect(screen.queryByText(dict.checkout.orderErrorTitle)).toBeNull();
  });

  // TASK-1984 (forms Rule 6b): a DTO 400 lands under the fields it names.
  describe("a server 400 with fieldErrors", () => {
    function createOrderRefuses(
      fieldErrors: { field: string; constraint: string }[],
    ) {
      server.use(
        http.post("*/api/orders", () =>
          HttpResponse.json(
            {
              statusCode: 400,
              error: "Bad Request",
              message: "shippingAddress.phone must be a valid phone number",
              fieldErrors,
            },
            { status: 400 },
          ),
        ),
      );
    }

    async function fillCourier(user: ReturnType<typeof userEvent.setup>) {
      await user.click(methodRadio("Кур'єр · Київ"));
      await fillRecipient(user);
      await user.type(
        screen.getByLabelText(dict.checkout.delivery.courierStreet),
        "вул. Дерибасівська",
      );
      await user.type(
        screen.getByLabelText(dict.checkout.delivery.courierHouse),
        "10",
      );
    }

    it("returns to step 1 with the error under the field, focused, and no banner", async () => {
      offer();
      createOrderRefuses([
        { field: "shippingAddress.phone", constraint: "isInternationalPhone" },
      ]);
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await fillCourier(user);
      await placeOrder(user);

      const phone = await screen.findByLabelText(dict.checkout.fields.phone);
      const message = await screen.findByText(dict.forms.phoneInvalid);
      expect(message).toHaveAttribute("id", "checkout-phone-error");
      expect(phone).toHaveAttribute("aria-invalid", "true");
      expect(phone).toHaveAttribute("aria-describedby", "checkout-phone-error");
      await waitFor(() => expect(phone).toHaveFocus());
      expect(screen.queryByText(dict.checkout.orderErrorTitle)).toBeNull();
      expect(screen.queryByText(/must be a valid phone/)).toBeNull();
    });

    it("maps the courier's address1 to the street and keeps only the remainder as a Ukrainian banner", async () => {
      offer();
      createOrderRefuses([
        { field: "shippingAddress.address1", constraint: "maxLength" },
        { field: "discountCode", constraint: "maxLength" },
      ]);
      setupBlankProfile();
      const user = userEvent.setup();
      renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await fillCourier(user);
      await placeOrder(user);

      const street = await screen.findByLabelText(
        dict.checkout.delivery.courierStreet,
      );
      expect(await screen.findByText(dict.forms.tooLong)).toHaveAttribute(
        "id",
        "checkout-courierStreet-error",
      );
      await waitFor(() => expect(street).toHaveFocus());
      expect(
        screen.getByText(dict.checkout.orderErrorTitle).parentElement,
      ).toHaveTextContent(dict.checkout.error400);
      expect(screen.queryByText(/must be a valid phone/)).toBeNull();
    });
  });

  describe("the chosen method is switched off mid-checkout (TASK-1998)", () => {
    /** An offer the test can change under the page, then refetch. */
    function changingOffer(
      initial: ReturnType<typeof makeDeliveryMethods>["methods"],
    ) {
      const state = { methods: initial };
      server.use(
        http.get("*/api/delivery/methods", () =>
          HttpResponse.json({
            data: makeDeliveryMethods({ methods: state.methods }),
          }),
        ),
      );
      return state;
    }

    /** What a window refocus does in the browser: refetch the offer. */
    async function refetchOffer(queryClient: QueryClient) {
      await act(() =>
        queryClient.invalidateQueries({
          queryKey: getGetDeliveryMethodsQueryKey(),
        }),
      );
    }

    it("on the review step: back to step 1, the lost method named, no premature «Місто є обов'язковим»", async () => {
      const offered = changingOffer(["NOVA_POSHTA", "PICKUP"]);
      setupBlankProfile();
      const order = captureOrder();
      const user = userEvent.setup();
      const { queryClient } = renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
      await fillRecipient(user);
      await user.click(
        screen.getByRole("button", { name: dict.checkout.nextStep }),
      );
      await screen.findByRole("heading", {
        name: dict.checkout.reviewHeading,
      });

      // The owner switches pickup off in the admin; the tab refetches.
      offered.methods = ["NOVA_POSHTA"];
      await refetchOffer(queryClient);

      const notice = await screen.findByText(
        dict.checkout.delivery.methodUnavailable.PICKUP,
      );
      expect(notice).toBeVisible();
      expect(notice.closest('[role="status"]')).not.toBeNull();
      // Step 2 can no longer be confirmed as read — and step 1 is the only
      // place the method can be changed.
      expect(
        screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
      ).toBeNull();
      await waitFor(() =>
        expect(notice.closest('[role="status"]')).toHaveFocus(),
      );
      // The replacement is named, its fields shown — and not yet scolded.
      expect(
        screen.getByRole("heading", {
          level: 2,
          name: dict.checkout.delivery.titles.NOVA_POSHTA,
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText(dict.checkout.fields.city),
      ).not.toHaveAttribute("aria-invalid");
      expect(screen.queryByText(dict.checkout.validation.city)).toBeNull();
      expect(order.body).toBeNull();
    });

    it("on step 1: the notice names the lost method and goes once another is picked", async () => {
      const offered = changingOffer(["NOVA_POSHTA", "PICKUP", "OTHER"]);
      setupBlankProfile();
      const user = userEvent.setup();
      const { queryClient } = renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      await user.click(methodRadio(dict.checkout.delivery.titles.PICKUP));
      offered.methods = ["NOVA_POSHTA", "OTHER"];
      await refetchOffer(queryClient);

      expect(
        await screen.findByText(
          dict.checkout.delivery.methodUnavailable.PICKUP,
        ),
      ).toBeVisible();
      expect(
        methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA),
      ).toBeChecked();
      expect(screen.queryByText(dict.checkout.validation.city)).toBeNull();

      await user.click(methodRadio(dict.checkout.delivery.titles.OTHER));
      expect(
        screen.queryByText(dict.checkout.delivery.methodUnavailable.PICKUP),
      ).toBeNull();
    });

    it("says nothing when the offer changes but the chosen method stays", async () => {
      const offered = changingOffer(["NOVA_POSHTA", "PICKUP"]);
      setupBlankProfile();
      const { queryClient } = renderWithProviders(<CheckoutView />, authed);
      await screen.findByRole("heading", { name: dict.checkout.title });

      offered.methods = ["NOVA_POSHTA"];
      await refetchOffer(queryClient);
      await waitFor(() =>
        expect(
          screen.queryByRole("radiogroup", {
            name: dict.checkout.delivery.methodHeading,
          }),
        ).toBeNull(),
      );

      for (const text of Object.values(
        dict.checkout.delivery.methodUnavailable,
      )) {
        expect(screen.queryByText(text)).toBeNull();
      }
    });
  });

  it("shows no «До безкоштовної…» bar when the shop set no free-shipping threshold (TASK-1998)", async () => {
    offer({ courier: { price: "150.00", freeFrom: null, cityName: "Київ" } });
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    // Nova Poshta has no threshold at all (an owner decision, B-12).
    expect(screen.queryByText(/До безкоштовної/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();

    await user.click(methodRadio("Кур'єр · Київ"));
    expect(
      screen.getByLabelText(dict.checkout.delivery.courierStreet),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(dict.checkout.delivery.courierRemaining),
    ).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("a failure that is not a refusal keeps the shopper on step 2, the alert on top", async () => {
    server.use(
      http.post("*/api/orders", () =>
        HttpResponse.json({ statusCode: 500 }, { status: 500 }),
      ),
    );
    setupBlankProfile();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await fillDelivery(user);
    await placeOrder(user);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      `${dict.checkout.orderErrorTitle}${dict.common.genericError}`,
    );
    // Still on step 2, above the read-back — not under the mobile bar.
    const heading = screen.getByRole("heading", {
      name: dict.checkout.reviewHeading,
    });
    expect(
      alert.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("courier with no city from the shop: the shopper types it, and it travels", async () => {
    offer({ courier: { price: "150.00", freeFrom: null, cityName: null } });
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await user.click(methodRadio(dict.checkout.delivery.titles.COURIER));
    await fillRecipient(user);
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierStreet),
      "вул. Соборна",
    );
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierHouse),
      "5",
    );
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    // Blocked on the missing city, and focus lands on it.
    const city = screen.getByLabelText(dict.checkout.fields.city);
    await waitFor(() => expect(city).toHaveFocus());
    expect(city).toHaveAttribute("aria-invalid", "true");

    await user.type(city, "Біла Церква");
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "COURIER",
      shippingAddress: { city: "Біла Церква", address1: "вул. Соборна, 5" },
    });
  });

  it("courier: the price joins the total, and street + house become address1", async () => {
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await user.click(methodRadio("Кур'єр · Київ"));
    // 998 ₴ of goods + 150 ₴ courier.
    await waitFor(() =>
      expect(summary().textContent?.replace(/\s/g, "")).toContain("1148₴"),
    );
    expect(
      screen.getByRole("progressbar", {
        name: dict.checkout.delivery.courierProgressAria,
      }),
    ).toHaveAttribute("aria-valuenow", "50");

    await fillRecipient(user);
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierStreet),
      "вул. Велика Васильківська",
    );
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.courierHouse),
      "10",
    );
    await user.type(
      screen.getByLabelText(
        new RegExp(dict.checkout.delivery.courierApartment),
      ),
      "4",
    );
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "COURIER",
      shippingAddress: {
        city: "Київ",
        address1: "вул. Велика Васильківська, 10, кв. 4",
      },
    });
    expect(order.body).not.toHaveProperty("pickupPointId");
  });

  it("other: card payment is off with the delivery reason, and a card choice falls back to cash", async () => {
    process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE,INSTALLMENTS";
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    const online = screen.getByRole("radio", {
      name: new RegExp(dict.checkout.payment.onlineTitle),
    });
    await user.click(online);
    expect(online).toBeChecked();

    await user.click(methodRadio(dict.checkout.delivery.titles.OTHER));

    await waitFor(() => expect(online).toBeDisabled());
    expect(online).toHaveAccessibleDescription(
      dict.checkout.delivery.paymentBlockedOther,
    );
    expect(
      screen.getByRole("radio", {
        name: new RegExp(dict.checkout.payment.onDeliveryTitle),
      }),
    ).toBeChecked();
    expect(
      screen.getByRole("radio", {
        name: new RegExp(dict.checkout.payment.onDeliveryTitle),
      }),
    ).toHaveAccessibleDescription(dict.checkout.delivery.onDeliveryNote.OTHER);
    // Nobody priced it: the total is goods only, and says so.
    expect(summary()).toHaveTextContent(
      dict.checkout.delivery.summaryWithoutShipping,
    );

    await fillRecipient(user);
    await user.type(
      screen.getByLabelText(dict.checkout.fields.city),
      "Ужгород",
    );
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.otherAddressLabel),
      "Укрпошта, індекс 88000",
    );
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "OTHER",
      paymentMethod: "ON_DELIVERY",
      shippingAddress: { city: "Ужгород", address1: "Укрпошта, індекс 88000" },
    });
  });

  it("a guest on «інша доставка» is told about the delivery, not offered a sign-in", async () => {
    process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
    server.use(http.get("*/api/cart", () => HttpResponse.json(makeCart())));
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, guest);
    await screen.findByRole("heading", { name: dict.checkout.title });

    const online = screen.getByRole("radio", {
      name: new RegExp(dict.checkout.payment.onlineTitle),
    });
    // TASK-2010: a guest gets card on an account created at checkout.
    expect(online).toHaveAccessibleDescription(
      expect.stringContaining(dict.checkout.payment.createsAccountNote),
    );

    await user.click(methodRadio(dict.checkout.delivery.titles.OTHER));

    await waitFor(() =>
      expect(online).toHaveAccessibleDescription(
        dict.checkout.delivery.paymentBlockedOther,
      ),
    );
    // Scoped to «Оплата»: the promo field in the summary has its own sign-in.
    const payment = screen
      .getByRole("radiogroup", { name: dict.checkout.payment.groupAria })
      .closest("section") as HTMLElement;
    expect(
      within(payment).queryByRole("link", {
        name: dict.checkout.payment.signIn,
      }),
    ).toBeNull();
  });

  it("Nova Poshta down: the order goes without deliveryMethod or refs, card is off (TASK-1097)", async () => {
    process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
    // OTHER switched off: the manual path must still go through.
    offer({ methods: ["NOVA_POSHTA", "PICKUP"] });
    server.use(
      http.get("*/api/delivery/cities", () =>
        HttpResponse.json({ statusCode: 503 }, { status: 503 }),
      ),
    );
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await fillRecipient(user);
    await user.type(screen.getByLabelText(dict.checkout.fields.city), "Ромни");
    expect(
      await screen.findByText(dict.checkout.delivery.npDownNotice),
    ).toBeInTheDocument();
    await user.type(
      screen.getByLabelText(dict.checkout.delivery.manualAddressLabel),
      "вул. Соборна, 5",
    );

    const online = screen.getByRole("radio", {
      name: new RegExp(dict.checkout.payment.onlineTitle),
    });
    expect(online).toBeDisabled();
    expect(online).toHaveAccessibleDescription(
      dict.checkout.delivery.paymentBlockedNpDown,
    );
    // Booked as OTHER, but the cash still changes hands at the carrier's
    // branch — the note follows the method the shopper chose (#np-down).
    expect(
      screen.getByRole("radio", {
        name: new RegExp(dict.checkout.payment.onDeliveryTitle),
      }),
    ).toHaveAccessibleDescription(
      dict.checkout.delivery.onDeliveryNote.NOVA_POSHTA,
    );

    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    const review = (
      await screen.findByRole("heading", { name: dict.checkout.reviewHeading })
    ).closest("section") as HTMLElement;
    expect(review).toHaveTextContent(
      `${dict.checkout.delivery.reviewAddress}Ромни, вул. Соборна, 5 ${dict.checkout.delivery.reviewManual}`,
    );
    await user.click(
      screen.getByRole("checkbox", { name: dict.checkout.consent.prefix }),
    );
    await user.click(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    );

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).not.toHaveProperty("deliveryMethod");
    expect(order.body!.shippingAddress).toEqual({
      firstName: "Олег",
      lastName: "Коваль",
      phone: "+380 50 123 4567",
      country: "UA",
      city: "Ромни",
      address1: "вул. Соборна, 5",
    });
  });

  it("Nova Poshta: sends the method with the picked refs", async () => {
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await fillDelivery(user);
    // The NP line turns into the real quote once a city is picked.
    await waitFor(() =>
      expect(
        methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA),
      ).toHaveAccessibleDescription(/60/),
    );
    await placeOrder(user);

    await waitFor(() => expect(order.body).not.toBeNull());
    expect(order.body).toMatchObject({
      deliveryMethod: "NOVA_POSHTA",
      shippingAddress: {
        city: NP_CITY,
        address1: NP_WAREHOUSE,
        npCityRef: "city-ref-1",
        npWarehouseRef: "wh-ref-1",
      },
    });
  });

  it("a city retyped under «інша доставка» does not ride back to Nova Poshta on the old refs", async () => {
    setupBlankProfile();
    const order = captureOrder();
    const user = userEvent.setup();
    renderWithProviders(<CheckoutView />, authed);
    await screen.findByRole("heading", { name: dict.checkout.title });

    await fillDelivery(user);
    await user.click(methodRadio(dict.checkout.delivery.titles.OTHER));
    // The NP branch's address does not land in the free-text field…
    expect(
      screen.getByLabelText(dict.checkout.delivery.otherAddressLabel),
    ).toHaveValue("");
    const city = screen.getByLabelText(dict.checkout.fields.city);
    await user.clear(city);
    await user.type(city, "Львів");

    await user.click(methodRadio(dict.checkout.delivery.titles.NOVA_POSHTA));
    // …and back on NP the branch is empty and Lviv has no Kyiv ref behind it.
    expect(
      screen.getByLabelText(dict.checkout.delivery.npWarehouseLabel),
    ).toHaveValue("");
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );

    expect(
      await screen.findByText(dict.checkout.delivery.validation.npCity),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: dict.checkout.reviewHeading }),
    ).not.toBeInTheDocument();
    expect(order.body).toBeNull();
  });
});

// ── TASK-773 + TASK-794: a session that expires mid-checkout ─────────────────
// These run the REAL AuthProvider and the real axios interceptor: the defect
// lived in the gap between them (the interceptor dropped its token, the
// context kept `isAuthenticated: true`), which a stubbed context cannot show.
describe("CheckoutView — the session expires mid-checkout (TASK-773, TASK-794)", () => {
  function renderWithRealSession() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    return render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <CheckoutView />
        </AuthProvider>
      </QueryClientProvider>,
    );
  }

  /** The bootstrap refresh restores a session; every later refresh is a 401. */
  function sessionThatExpires() {
    let refreshCalls = 0;
    server.use(
      http.post("*/api/auth/refresh", () => {
        refreshCalls += 1;
        return refreshCalls === 1
          ? HttpResponse.json({ data: { accessToken: "header.payload.sig" } })
          : HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
      }),
      http.get("*/api/cart", () => HttpResponse.json(makeCart())),
    );
  }

  beforeEach(() => {
    mockReplace.mockClear();
    mockPush.mockClear();
    delete process.env.NEXT_PUBLIC_PAYMENT_METHODS;
    setAccessToken(null);
    markSessionActive();
  });

  afterEach(() => {
    setAccessToken(null);
    clearSessionMarker();
  });

  it("shows the guest contact block once the refresh fails", async () => {
    sessionThatExpires();
    // The profile prefill is the first authenticated call — its 401 is what
    // sends the interceptor to a refresh that no longer works.
    server.use(
      http.get("*/api/users/me", () =>
        HttpResponse.json({ message: "Unauthorized" }, { status: 401 }),
      ),
    );

    renderWithRealSession();

    await screen.findByRole("heading", { name: dict.checkout.title });
    // Before TASK-773 the context stayed signed in and this field never came.
    expect(
      await screen.findByLabelText(dict.checkout.guest.emailLabel),
    ).toBeInTheDocument();
  });

  it("sends a blocked review-step submit back to the field that blocks it", async () => {
    sessionThatExpires();
    let orderCalls = 0;
    server.use(
      http.get("*/api/users/me", () =>
        HttpResponse.json(makeUser({ firstName: "", lastName: "", phone: "" })),
      ),
      // The session dies exactly here: the order POST earns a 401 and the
      // refresh behind it fails.
      http.post("*/api/orders", () => {
        orderCalls += 1;
        return HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
      }),
    );

    const user = userEvent.setup();
    renderWithRealSession();

    await screen.findByRole("heading", { name: dict.checkout.title });
    // Signed in: no email field on step 1.
    await waitFor(() =>
      expect(screen.getByLabelText(dict.checkout.fields.firstName)).toHaveValue(
        "",
      ),
    );
    expect(
      screen.queryByLabelText(dict.checkout.guest.emailLabel),
    ).not.toBeInTheDocument();
    await fillDelivery(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.nextStep }),
    );
    await screen.findByRole("heading", { name: dict.checkout.reviewHeading });

    await acceptConsent(user);
    await user.click(
      screen.getByRole("button", { name: dict.checkout.placeOrder }),
    );
    await waitFor(() => expect(orderCalls).toBe(1));

    // Now a guest, whose schema requires an email that step 2 does not render.
    // The second press used to do nothing at all — the silent button.
    await user.click(
      await screen.findByRole("button", { name: dict.checkout.placeOrder }),
    );

    expect(
      await screen.findByText(dict.checkout.guest.validationEmailRequired),
    ).toBeInTheDocument();
    const email = screen.getByLabelText(dict.checkout.guest.emailLabel);
    await waitFor(() => expect(email).toHaveFocus());
    expect(orderCalls).toBe(1);
  });

  // TASK-2010: card is no longer closed to a guest — it comes with an account
  // created at checkout — so a lapsed session keeps the choice and ticks
  // «Створити акаунт» for it instead of switching to cash on delivery.
  it("keeps the chosen card when the session lapses, ticking «Створити акаунт» for it", async () => {
    process.env.NEXT_PUBLIC_PAYMENT_METHODS = "ONLINE";
    sessionThatExpires();
    server.use(
      http.get("*/api/users/me", () => HttpResponse.json(makeUser())),
      http.get("*/api/protected", () =>
        HttpResponse.json({ message: "Unauthorized" }, { status: 401 }),
      ),
    );

    const user = userEvent.setup();
    renderWithRealSession();

    await screen.findByRole("heading", { name: dict.checkout.title });
    const online = await screen.findByRole("radio", { name: /Картка онлайн/ });
    await waitFor(() => expect(online).toBeEnabled());
    await user.click(online);
    expect(online).toBeChecked();

    // Any authenticated call can be the one that finds the session gone.
    await act(async () => {
      await expect(api.get("/api/protected")).rejects.toBeTruthy();
    });

    const box = await screen.findByRole("checkbox", {
      name: dict.checkout.guest.createAccountLabel,
    });
    await waitFor(() => expect(box).toBeChecked());
    expect(online).toBeEnabled();
    expect(online).toBeChecked();
    expect(
      screen.getByText(dict.checkout.guest.createAccountForCard),
    ).toBeInTheDocument();
  });
});
