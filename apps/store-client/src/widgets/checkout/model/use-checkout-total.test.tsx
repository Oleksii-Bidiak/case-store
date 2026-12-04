import { delay, http, HttpResponse } from "msw";
import { server } from "@/shared/test/msw-server";
import { renderWithProviders, screen } from "@/shared/test/render";
import { clearAppliedDiscount } from "@/features/apply-discount";
import type { DeliverySelection } from "@/features/checkout";
import { useCheckoutTotal } from "./use-checkout-total";

/**
 * TASK-2054 (owner decision B-13): the recipient pays Nova Poshta at the branch
 * at NP's tariff. Its estimate is shown beside the delivery row, never added to
 * «До сплати» — the amount LiqPay signs and the cash-on-delivery the operator
 * collects follow the same total on the server.
 */
const authed = {
  auth: { isAuthenticated: true, accessToken: "token" },
} as const;

function Probe({ delivery }: { delivery: DeliverySelection }) {
  const { totalText, quote, excludesShipping, paidAtBranch } =
    useCheckoutTotal(delivery);
  return (
    <dl>
      <dt>total</dt>
      <dd data-testid="total">{totalText?.replace(/\s/g, "") ?? ""}</dd>
      <dt>quote</dt>
      <dd data-testid="quote">{quote.kind}</dd>
      <dt>excludes</dt>
      <dd data-testid="excludes">{String(excludesShipping)}</dd>
      <dt>branch</dt>
      <dd data-testid="branch">{String(paidAtBranch)}</dd>
    </dl>
  );
}

describe("useCheckoutTotal", () => {
  beforeEach(() => {
    clearAppliedDiscount();
    window.sessionStorage.clear();
  });

  it("leaves the Nova Poshta estimate out of the total and says it is paid at the branch", async () => {
    renderWithProviders(
      <Probe delivery={{ method: "NOVA_POSHTA", npCityRef: "city-ref-1" }} />,
      authed,
    );

    expect(await screen.findByText("carrier-estimate")).toBeInTheDocument();
    // 998 ₴ of goods (default cart); the 60 ₴ estimate is not in it.
    expect(screen.getByTestId("total")).toHaveTextContent("998₴");
    expect(screen.getByTestId("excludes")).toHaveTextContent("false");
    expect(screen.getByTestId("branch")).toHaveTextContent("true");
  });

  it("still adds the courier's price — it is the shop's own", async () => {
    renderWithProviders(<Probe delivery={{ method: "COURIER" }} />, authed);

    expect(await screen.findByText("amount")).toBeInTheDocument();
    expect(screen.getByTestId("total")).toHaveTextContent("1148₴");
    expect(screen.getByTestId("branch")).toHaveTextContent("false");
  });

  // MX review of TASK-2054: the note under «До сплати» must not blink out while
  // the estimate is being fetched — the branch pays NP whatever the figure is.
  it("is «paid at the branch» while the estimate is still being calculated", async () => {
    server.use(
      http.get("*/api/delivery/estimate", async () => {
        await delay("infinite");
        return HttpResponse.json({ data: null });
      }),
    );
    renderWithProviders(
      <Probe delivery={{ method: "NOVA_POSHTA", npCityRef: "city-ref-1" }} />,
      authed,
    );

    expect(await screen.findByText("calculating")).toBeInTheDocument();
    expect(screen.getByTestId("branch")).toHaveTextContent("true");
  });

  it("is not «paid at the branch» on the manual path — an operator quotes it", async () => {
    renderWithProviders(
      <Probe delivery={{ method: "NOVA_POSHTA", npManual: true }} />,
      authed,
    );

    expect(await screen.findByText("pending")).toBeInTheDocument();
    expect(screen.getByTestId("excludes")).toHaveTextContent("true");
    expect(screen.getByTestId("branch")).toHaveTextContent("false");
  });
});
