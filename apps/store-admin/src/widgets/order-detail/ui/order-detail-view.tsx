"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CopyIcon, CopyPlusIcon } from "lucide-react";
import {
  formatOrderNumber,
  orderLabel,
  isPreShipmentStatus,
  isShippingCostPending,
  npPaidAtBranch,
  orderDerivedMarks,
  orderStatusBadgeVariant,
  orderHeadlineStatusLabel,
  orderListHref,
  orderRefusalReasonLabel,
  paymentStatusBadgeVariant,
  orderPaymentStatusLabel,
  useAdminOrderControllerFindById,
  useAdminOrderControllerGetHistory,
  type OrderEntity,
} from "@/entities/order";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import { OrderStatusSelect } from "@/features/order-status-update";
// TASK-1963: «Оформити повернення» — composed here because the «Оплата» block
// points at the same dialog when money for shipped goods goes back by return.
import { ReturnCreateAction } from "@/features/return-create";
// TASK-2575: «Посилку повернуто на склад» on a cancelled shipped order.
import { OrderParcelReturnAction } from "@/features/order-parcel-return";
// TASK-2050: «Відмова / не забрав» on a shipped order.
import { OrderParcelRefusalAction } from "@/features/order-parcel-refusal";
// TASK-484: "give the buyer a link to their own order" — a mutation with its own
// one-shot state, so it lives in features, not here.
import { OrderAccessLinkCard } from "@/features/order-access-link";
import {
  Badge,
  Button,
  InfoHint,
  LabelTooltip,
  RowActionsMenu,
  Separator,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type RowActionItem,
} from "@/shared/ui";
import { toast } from "@/shared/ui/toast";
import { dict } from "@/shared/config";
import {
  formatCurrency,
  formatDateTime,
  formatTime,
  formatUAPhone,
  isValidUAPhone,
} from "@/shared/lib";
import { OPERATIONAL_LIST_QUERY } from "@/shared/lib/query-freshness";
import { useNow } from "@/shared/lib/use-now";
import { orderPath } from "../model/order-path";
import { OrderDeliverySection, npAtBranchCost } from "./order-delivery-section";
import { OrderDetailSkeleton } from "./order-detail-skeleton";
import { OrderPaymentBlock } from "./order-payment-block";
import { OrderReturnsSection } from "./order-returns-section";
import { OrderTimeline } from "./order-timeline";

const d = dict.orders;

/** How often the open card re-reads its order (TASK-629). */
const ORDER_REFETCH_MS = 60_000;
/** The «Очікує оплати · N хв» count is in minutes — tick once a minute. */
const MARK_TICK_MS = 60_000;

const card = "flex flex-col gap-3 rounded-lg border border-border p-4";

interface OrderDetailViewProps {
  orderId: string;
  /**
   * TASK-1977: the `from` query of the card's URL — the list query it was
   * opened with. «← Замовлення» and the not-found redirect go back to that
   * list (`orderListHref`); absent → the plain `/orders`.
   */
  from?: string | string[];
}

interface AddressFields {
  firstName?: string;
  lastName?: string;
  company?: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  phone?: string;
}

const phoneText = (raw: string) =>
  isValidUAPhone(raw) ? formatUAPhone(raw) : raw;

function copyNumber(order: OrderEntity) {
  const number = formatOrderNumber(order.number);
  const write = navigator.clipboard?.writeText(number);
  if (!write) {
    toast.error(d.copyFailed);
    return;
  }
  write.then(
    () => toast.success(d.copiedNumber(number)),
    () => toast.error(d.copyFailed),
  );
}

/**
 * «Копія #старе» on a copy; «Замінено на #нове» on a cancelled original, or
 * «Копії: …» on one that stayed live (TASK-2048). Nothing on any other order.
 */
function CopyLinks({
  order,
}: {
  order: Pick<
    OrderEntity,
    | "copiedFromId"
    | "copiedFromNumber"
    | "copyIds"
    | "copyNumbers"
    | "replacedById"
    | "replacedByNumber"
  >;
}) {
  // «Замінено на» only for the copy whose «Скасувати #старе» cancelled this
  // order (the server's `replacedById`); every other copy — made while it
  // stayed live, or of it once cancelled — is listed under «Копії».
  const replacedById = order.replacedById ?? null;
  // TASK-2051: `copyNumbers` runs parallel to `copyIds` — pair them before
  // filtering, or the numbers would shift by one past the replacing copy.
  const copies = (order.copyIds ?? [])
    .map((id, index) => ({ id, number: order.copyNumbers?.[index] }))
    .filter((copy) => copy.id !== replacedById);
  if (!order.copiedFromId && !replacedById && copies.length === 0) return null;
  const orderLink = (id: string, number: number | null | undefined) => (
    <Link
      key={id}
      href={`/orders/${id}`}
      title={id}
      className="font-mono text-primary hover:underline"
    >
      {orderLabel(number, id)}
    </Link>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {order.copiedFromId ? (
        <span className="flex items-center gap-1.5">
          {d.copyOf} {orderLink(order.copiedFromId, order.copiedFromNumber)}
        </span>
      ) : null}
      {replacedById ? (
        <span className="flex items-center gap-1.5">
          {d.replacedBy} {orderLink(replacedById, order.replacedByNumber)}
        </span>
      ) : null}
      {copies.length ? (
        <span className="flex flex-wrap items-center gap-1.5">
          {d.copiesLabel}{" "}
          {copies.map((copy) => orderLink(copy.id, copy.number))}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Why the parcel never reached the buyer, and the operator's remark on it
 * (TASK-2050) — on an order cancelled by «Відмова / не забрав». Nothing on any
 * other order: the server clears the reason when the order leaves CANCELLED.
 */
function RefusalFacts({
  order,
}: {
  order: Pick<OrderEntity, "refusalReason" | "refusalNote">;
}) {
  if (!order.refusalReason) return null;
  const note = order.refusalNote?.trim();
  return (
    <div
      role="group"
      aria-label={d.parcelRefusalFactsAria}
      className="flex flex-col gap-1 text-sm text-muted-foreground"
    >
      <span className="flex flex-wrap items-baseline gap-1.5">
        <span>{d.parcelRefusalReasonTerm}</span>
        <span className="text-foreground">
          {orderRefusalReasonLabel(order.refusalReason)}
        </span>
      </span>
      {note ? (
        <span className="flex flex-wrap items-baseline gap-1.5">
          <span>{d.parcelRefusalNoteTerm}</span>
          <span className="break-words whitespace-pre-wrap text-foreground">
            {note}
          </span>
        </span>
      ) : null}
    </div>
  );
}

/**
 * The order card (wave 198, TASK-1046, OrdersProposal К1–К4).
 *
 * Header: «← Замовлення», the number in mono with «Скопіювати номер», the
 * status / payment / stock badges and the derived marks, then the actions —
 * «Змінити статус ▾» (the server's legal moves, the unavailable ones with a
 * reason), the natural next step as the primary button, «⋯». Below: the order
 * path, then two columns from lg (positions + totals, payment, history | client,
 * delivery and operator data, customer note, returns, buyer link); one column
 * on a phone.
 *
 * Every control keeps its gate: without `orders:write` the status menu,
 * «Записати надходження», the address edit and the details form are ABSENT
 * (TASK-715), and one line says so. Money is read and moved only in the
 * «Оплата» block (R2, TASK-1967); the header payment badge is display only.
 *
 * Address and ТТН/notes still save separately — two forms in one card, each with
 * its own lock token and 409 handling. One «Зберегти» for both is TASK-994: the
 * API can take them in one PATCH (TASK-786), but merging two RHF forms with
 * their own dirty/lock state is a change of its own, not a relayout.
 */
export function OrderDetailView({ orderId, from }: OrderDetailViewProps) {
  const router = useRouter();
  const listHref = orderListHref(from);
  const { can, arePermissionsLoading } = useAuth();
  // Two answers, not one boolean negated: until the grant set arrives neither is
  // true, so the card renders neither the controls nor the «view only» line.
  const canWriteOrders = !arePermissionsLoading && can(PERM.ordersWrite);
  const isReadOnly = !arePermissionsLoading && !can(PERM.ordersWrite);
  // TASK-629: the card is a working surface — operational freshness plus a
  // one-minute poll. Both forms seed through RHF `values` + `keepDirtyValues`
  // and hold the lock token of the version being edited (`useEditLockToken`).
  const { data, dataUpdatedAt, isLoading, isError, error } =
    useAdminOrderControllerFindById(orderId, {
      query: { ...OPERATIONAL_LIST_QUERY, refetchInterval: ORDER_REFETCH_MS },
    });
  // The same history the timeline reads (one cache entry): the order path
  // takes its timestamps from it.
  const history = useAdminOrderControllerGetHistory(orderId);
  // The minute count moves between refetches too: a pure tick combined with the
  // fetch instant, never `Date.now()` in render (see `useNow`).
  const tick = useNow(MARK_TICK_MS);
  const marksNow = Math.max(dataUpdatedAt, tick ?? 0);
  // TASK-1963: one «Оформити повернення» dialog, opened from its own button or
  // from the status control's REFUNDED-without-a-return warning.
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);

  const isNotFound = error?.response?.status === 404;

  useEffect(() => {
    if (isNotFound) {
      router.replace(listHref);
    }
  }, [isNotFound, router, listHref]);

  // TASK-2051: the tab names the order by its human number. The server cannot
  // (no session there — see the page's metadata), so it is set once loaded.
  // It is given back on leaving: another order has the same server title, so
  // Next would not rewrite it and the tab would keep this order's number while
  // that one loads. A title the next page has already set is left alone.
  const loadedNumber = data?.data?.number;
  useEffect(() => {
    if (loadedNumber === undefined) return;
    const title = d.metaTitleDetail(formatOrderNumber(loadedNumber));
    document.title = title;
    return () => {
      if (document.title === title) {
        document.title = d.metaTitleDetailPending;
      }
    };
  }, [loadedNumber]);

  if (isLoading) {
    return <OrderDetailSkeleton />;
  }

  if (isError && !isNotFound) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {d.loadOneError}
      </p>
    );
  }

  const order = data?.data;
  if (!order) {
    return null;
  }

  const shipping = (order.shippingAddress ?? null) as AddressFields | null;
  const billing = (order.billingAddress ?? null) as AddressFields | null;
  const billingDiffers =
    billing && JSON.stringify(billing) !== JSON.stringify(shipping);

  // TASK-425: the add-ons are inside `total` and in none of the line rows.
  const hasAddons = order.items.some((item) => (item.addons?.length ?? 0) > 0);
  const addonsTotal = Number(order.addonsTotal ?? 0);
  const npAtBranch = npPaidAtBranch(order);

  // Stock-hold badges (TASK-254).
  const holdsStock =
    isPreShipmentStatus(order.status) && order.restockedAt == null;
  const heldQuantity = holdsStock
    ? order.items.reduce((sum, item) => sum + item.quantity, 0)
    : 0;

  // `d.title` adds the «#» itself.
  const heading = d.title(String(order.number));
  const hashAt = heading.lastIndexOf("#");

  // «⋯ Інші дії» — only what exists today. The buyer link is issued for guest
  // orders only (TASK-623), so the shortcut is offered only there.
  const moreActions: RowActionItem[] = order.userId
    ? []
    : [{ label: d.accessLinkAction, href: "#order-access-link" }];
  const more = moreActions.length ? (
    <RowActionsMenu label={d.moreActionsAria} items={moreActions} />
  ) : null;
  // TASK-2048: «Створити копію» — on any order; the create form decides
  // whether «Скасувати #старе» is offered.
  const copyAction = (
    <Button asChild variant="outline">
      <Link href={`/orders/new?copyOf=${order.id}`}>
        <CopyPlusIcon aria-hidden="true" />
        {d.copyAction}
      </Link>
    </Button>
  );
  // Renders nothing without `returns:write` or off SHIPPED / DELIVERED.
  const returnAction = (
    <ReturnCreateAction
      order={order}
      open={returnDialogOpen}
      onOpenChange={setReturnDialogOpen}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      <Link
        href={listHref}
        className="self-start rounded-xs text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {d.back}
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-2xl font-semibold tracking-tight text-foreground">
              {heading.slice(0, hashAt)}
              <span className="font-mono tracking-wide">
                {heading.slice(hashAt)}
              </span>
            </h2>
            <LabelTooltip label={d.rowCopyNumber}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={d.rowCopyNumber}
                className="text-muted-foreground"
                onClick={() => copyNumber(order)}
              >
                <CopyIcon aria-hidden="true" />
              </Button>
            </LabelTooltip>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* TASK-1970: «Скасовано · кошти повернено» — a cancelled order
                never becomes REFUNDED, so its money going back is said here. */}
            <Badge variant={orderStatusBadgeVariant(order.status)}>
              {orderHeadlineStatusLabel(order)}
            </Badge>
            <Badge variant={paymentStatusBadgeVariant(order.paymentStatus)}>
              {orderPaymentStatusLabel(order)}
            </Badge>
            {holdsStock ? (
              <Badge variant="warning">{d.holdsStock(heldQuantity)}</Badge>
            ) : order.restockedAt != null ? (
              <Badge variant="secondary">
                {d.restockedAt(formatTime(order.restockedAt))}
              </Badge>
            ) : null}
            {/* TASK-2050: a refused parcel still on its way back — the server's
                flag, gone by itself once the stock is returned. */}
            {order.parcelReturning ? (
              <Badge variant="warning">{d.parcelReturningChip}</Badge>
            ) : null}
            {/* TASK-470 / 471 / 472: the derived marks of B-1, by the same
                function the LIST uses; the clock is the fetch instant advanced
                by a one-minute tick (TASK-629), never `Date.now()` in render. */}
            {orderDerivedMarks(order, marksNow).map((mark) => (
              <Badge key={mark.kind} variant={mark.variant}>
                {mark.label}
              </Badge>
            ))}
            <span className="text-xs text-muted-foreground">
              {d.timeline(
                formatDateTime(order.createdAt),
                formatDateTime(order.updatedAt),
              )}
            </span>
          </div>
          <CopyLinks order={order} />
          <RefusalFacts order={order} />
        </div>

        {/* `#order-status`: the list's «⋯ → Змінити статус…» lands here. */}
        <div
          id="order-status"
          className="flex scroll-mt-20 flex-col items-start gap-2 lg:items-end"
        >
          {canWriteOrders ? (
            // TASK-332: the control takes only the id — the legal moves AND the
            // lock token come from the server.
            <OrderStatusSelect
              orderId={order.id}
              trailing={
                <>
                  {returnAction}
                  {/* TASK-2050: renders only on a SHIPPED order. */}
                  <OrderParcelRefusalAction order={order} />
                  {/* TASK-2575: renders only when the server allows it. */}
                  {order.canReturnParcel ? (
                    <OrderParcelReturnAction order={order} />
                  ) : null}
                  {copyAction}
                  {more}
                </>
              }
            />
          ) : isReadOnly ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* TASK-715: the absence is deliberate, and says so. */}
              <p className="text-sm text-muted-foreground">
                {dict.common.viewOnly}
              </p>
              {/* `returns:write` without `orders:write` still files a return. */}
              {returnAction}
              {more}
            </div>
          ) : null}
        </div>
      </div>

      <Stepper
        aria-label={d.stepsAria}
        steps={orderPath(order, history.data?.data)}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Main column */}
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <section className="flex flex-col overflow-hidden rounded-lg border border-border">
            <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
              <h3 className="text-sm font-semibold text-foreground">
                {d.itemsHeading}
              </h3>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{d.itemProduct}</TableHead>
                  <TableHead hideOnMobile className="text-right">
                    {d.itemUnitPrice}
                  </TableHead>
                  <TableHead hideOnMobile className="text-right">
                    {d.itemQty}
                  </TableHead>
                  <TableHead className="text-right">
                    {d.itemLineTotal}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {order.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/products/${item.productId}/edit`}
                          aria-label={d.viewProductAria(item.productName)}
                          className="font-medium text-primary hover:underline"
                        >
                          {item.productName}
                        </Link>
                        {/* TASK-470: a LINE mark — the server names the
                              lines (`unavailableItemIds`); absent means "not
                              measured", so `?.` renders nothing. */}
                        {order.unavailableItemIds?.includes(item.id) ? (
                          // TASK-1978: tappable «ⓘ» chip, not a `title`.
                          <InfoHint
                            badgeVariant="destructive"
                            hint={d.markItemUnavailableHint}
                          >
                            {d.markItemUnavailable}
                          </InfoHint>
                        ) : null}
                      </div>
                      {/* TASK-425: the add-ons bought with this line, under
                            its name (К1) — NOT folded into the line sum:
                            `lineTotal` excludes them, `addonsTotal` holds them. */}
                      {item.addons?.map((addon) => (
                        <span
                          key={addon.id}
                          className="block text-xs text-muted-foreground"
                        >
                          + {addon.name} · {formatCurrency(addon.price)}
                        </span>
                      ))}
                      {/* Below md the price and quantity columns fold into
                            one line under the name (К4). */}
                      <span className="text-xs text-muted-foreground md:hidden">
                        {item.quantity} × {formatCurrency(item.price)}
                      </span>
                    </TableCell>
                    <TableCell hideOnMobile className="text-right">
                      {formatCurrency(item.price)}
                    </TableCell>
                    <TableCell hideOnMobile className="text-right">
                      {item.quantity}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(item.lineTotal)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div
              role="group"
              aria-label={d.summary}
              className="flex flex-col gap-1.5 border-t px-4 py-3"
            >
              <SummaryRow
                label={d.subtotal}
                value={formatCurrency(order.subtotal)}
              />
              {/* TASK-425: the missing row — hidden at zero. */}
              {addonsTotal > 0 ? (
                <SummaryRow
                  label={d.addonsTotal}
                  value={formatCurrency(order.addonsTotal)}
                />
              ) : null}
              {/* TASK-425: a discount with no code cannot be explained. */}
              <SummaryRow
                label={
                  order.discountCode
                    ? d.discountWithCode(order.discountCode)
                    : d.discount
                }
                value={formatCurrency(order.discount)}
              />
              {/* TASK-648: an OTHER order's 0 is a placeholder, not free; a
                  booked cost is shown as booked — «Разом» includes it.
                  TASK-2054: an NP order's 0 is paid at the branch. */}
              <SummaryRow
                label={d.shipping}
                value={
                  isShippingCostPending(order)
                    ? d.deliveryCostNotCalculated
                    : npAtBranch
                      ? npAtBranchCost(npAtBranch.estimate)
                      : formatCurrency(order.shippingCost)
                }
              />
              <SummaryRow label={d.tax} value={formatCurrency(order.tax)} />
              <Separator className="my-1" />
              <div className="flex items-center justify-between text-sm font-semibold text-foreground">
                <span>{d.total}</span>
                <span className="tabular-nums">
                  {formatCurrency(order.total)}
                </span>
              </div>
            </div>
            {/* TASK-341: no "edit lines" control, and this says so. */}
            <div className="flex flex-col gap-1 border-t px-4 py-3">
              {hasAddons ? (
                <p className="text-xs text-muted-foreground">{d.addonsHint}</p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {d.itemsLockedHint}
              </p>
            </div>
          </section>

          {/* R2 (TASK-1967): the ONE place money is read and moved — the
              summary and journal for any reader, each action under its own
              grant. The header badge above is display only. */}
          <OrderPaymentBlock
            order={order}
            onCreateReturn={() => setReturnDialogOpen(true)}
          />

          {/* TASK-251: the status / payment / waybill history. */}
          <section className={card}>
            <h3 className="text-sm font-semibold text-foreground">
              {d.timelineHeading}
            </h3>
            <OrderTimeline
              orderId={order.id}
              customerUserId={order.userId}
              deliveryMethod={order.deliveryMethod}
            />
          </section>
        </div>

        {/* Side column */}
        <div className="flex min-w-0 flex-col gap-6">
          <CustomerCard order={order} />

          {/* «Доставка» (TASK-648, ДН-1.13): one block for the four methods,
              with the address correction, the waybill and the internal notes
              — two forms, one card, as before. */}
          <OrderDeliverySection order={order} />

          {order.notes ? (
            // TASK-336: the CUSTOMER's own note, read-only and labelled as such.
            <section className={card}>
              <h3 className="text-sm font-semibold text-foreground">
                {d.notes}
              </h3>
              <p className="text-sm whitespace-pre-wrap text-foreground">
                {order.notes}
              </p>
              <p className="text-xs text-muted-foreground">
                {d.customerNotesHint}
              </p>
            </section>
          ) : null}

          {/* TASK-724: the order's return requests (absent without
              `returns:read`). */}
          <OrderReturnsSection orderId={order.id} />

          {/* TASK-484 / 623: the buyer's link — guest orders only. */}
          <div id="order-access-link" className="scroll-mt-20">
            <OrderAccessLinkCard orderId={orderId} userId={order.userId} />
          </div>

          {billingDiffers ? (
            <section className={card}>
              <h3 className="text-sm font-semibold text-foreground">
                {d.billingAddress}
              </h3>
              <AddressLines address={billing} />
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * «Клієнт» + «Гість»/«Акаунт» (TASK-425): name, phone and email, each line only
 * when the order has it — an operator's phone order carries no email
 * (TASK-426), and an empty row there read as a broken card.
 *
 * «N замовлень · сума · Усі →» of the artboard needs an aggregate the API does
 * not have (TASK-1046's API tail), so it is not drawn.
 */
function CustomerCard({ order }: { order: OrderEntity }) {
  if (!order.customer && !order.guest) return null;
  const guest = !order.customer;
  const name = order.customer
    ? [order.customer.firstName, order.customer.lastName]
        .filter(Boolean)
        .join(" ")
    : (order.guest?.name ?? "");
  const phone = order.customer ? null : (order.guest?.phone ?? null);
  const email = order.customer
    ? order.customer.email
    : (order.guest?.email ?? null);

  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{d.customer}</h3>
        <Badge variant={guest ? "warning" : "secondary"}>
          {guest ? d.customerTypeGuest : d.customerTypeAccount}
        </Badge>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        {name ? <span className="text-foreground">{name}</span> : null}
        {phone ? (
          <a
            href={`tel:+${phone.replace(/\D/g, "")}`}
            className="self-start rounded-xs text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {phoneText(phone)}
          </a>
        ) : null}
        {email ? (
          <a
            href={`mailto:${email}`}
            className="self-start rounded-xs break-all text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {email}
          </a>
        ) : null}
      </div>
    </section>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
      <span>{label}</span>
      <span className="text-right text-foreground tabular-nums">{value}</span>
    </div>
  );
}

/** The address itself, without a card around it. */
function AddressLines({ address }: { address: AddressFields | null }) {
  if (!address) {
    return null;
  }

  const name = [address.firstName, address.lastName].filter(Boolean).join(" ");
  const cityLine = [address.city, address.state, address.postalCode]
    .filter(Boolean)
    .join(", ");

  return (
    <address className="text-sm text-foreground not-italic">
      {name ? <div>{name}</div> : null}
      {address.company ? <div>{address.company}</div> : null}
      {address.address1 ? <div>{address.address1}</div> : null}
      {address.address2 ? <div>{address.address2}</div> : null}
      {cityLine ? <div>{cityLine}</div> : null}
      {address.country ? <div>{address.country}</div> : null}
      {address.phone ? <div>{address.phone}</div> : null}
    </address>
  );
}
