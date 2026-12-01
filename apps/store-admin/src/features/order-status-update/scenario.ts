import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц3 «Замовлення від нового до оплаченого» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts`: the admin shell's help sheet imports the data, and must not drag
 * the status picker into its bundle. Same for the Playwright spec, which walks
 * these very steps (`e2e/admin-scenarios.spec.ts`).
 *
 * Every on-screen name comes from the dictionary through `ui(...)`. The order
 * STATUS names are not in the dictionary (`entities/order/status-label.ts`
 * holds them), so the steps name the buttons that move an order, never the
 * status it lands in.
 */

const tabNew = ui("orders", "tabNew");
const tabShipped = ui("orders", "tabShipped");
const confirm = ui("orderStatus", "nextConfirm");
const changeStatus = ui("orders", "updateStatus");
const ship = ui("orderStatus", "nextShip");
const deliver = ui("orderStatus", "nextDeliver");
const pickupReady = ui("orderStatus", "nextPickupReady");
const unpaidTitle = ui("orderStatus", "unpaidShipTitle");
const unpaidConfirm = ui("orderStatus", "unpaidShipConfirm");
const unpaidCancel = ui("orderStatus", "unpaidShipCancel");
const deliveryBlock = ui("orders", "deliveryHeading");
const waybill = ui("orders", "trackingNumber");
const waybillSave = ui("orders", "detailsSave");
const pickup = ui3("orders", "deliveryMethodLabels", "PICKUP");
const courier = ui3("orders", "deliveryMethodLabels", "COURIER");
const paymentBlock = ui("orderMoney", "heading");
const toPay = ui("orderMoney", "toPay", "…");
const codDue = ui("orderMoney", "dueNovaPoshta", "…");
const debt = ui("orderMoney", "debt", "…");
const signals = ui("orders", "filterSignals");
const debtChip = ui("orders", "debtChip");
const receipt = ui("orderMoney", "receiptAction");
const receiptNp = ui3("orderMoney", "receiptKinds", "COD_NOVA_POSHTA");
const receiptAtPoint = ui3("orderMoney", "receiptKinds", "PAID_AT_POINT");
const receiptSubmit = ui("orderMoney", "receiptSubmit", "…");
const pickupDue = ui("orderMoney", "duePickup", "…");
const paid = ui3("orderStatus", "paymentLabels", "PAID");
/** The registry toolbar's «Фільтри». */
const filtersButton = ui3("common", "registry", "filters");

/** Worded exactly as the section help words it (`help-content.ts`). */
const changeOrders = {
  permission: PERM.ordersWrite,
  phrase: "змінювати статуси та ТТН",
};

export const ORDERS_SCENARIO: Scenario = {
  id: "orders",
  title: "Замовлення від нового до оплаченого (Нова Пошта і самовивіз)",
  summary: `Підтвердити, вписати ТТН, відправити, позначити отриманим і записати гроші. Самовивіз — те саме, але «${pickupReady.text}» і оплата на точці.`,
  steps: [
    {
      id: "orders.confirm",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: confirm },
      do: `Вкладка «${tabNew.text}» → картка замовлення → «${confirm.text}». Інший перехід — у «${changeStatus.text}»: там лише дозволені зараз (уперед, можна й через кілька кроків, або скасувати). Статус повернення коштів руками не ставлять — він стає сам, коли гроші за поверненням виплачено.`,
      expect: `Головна кнопка тепер «${ship.text}». У блоці «${paymentBlock.text}» — «${toPay.text}» і «${codDue.text}»: це ще не борг.`,
      rights: [changeOrders],
    },
    {
      id: "orders.waybill",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: waybillSave },
      do: `Блок «${deliveryBlock.text}» → «${waybill.text}»: номер з кабінету Нової Пошти, 14 цифр → «${waybillSave.text}».`,
      expect: `ТТН збережено, статус не змінився: для відправки ТТН не обов'язкова. Якщо замовлення вже відправлене, перша ТТН іде покупцю листом. Для «${pickup.text}» і «${courier.text}» цього поля немає.`,
      rights: [changeOrders],
    },
    {
      id: "orders.ship",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: ship },
      do: `Посилка пішла — «${ship.text}». Якщо замовлення оплачують онлайн, а оплата ще не прийшла, панель спитає «${unpaidTitle.text}»: «${unpaidConfirm.text}» або «${unpaidCancel.text}».`,
      expect: `Замовлення у вкладці «${tabShipped.text}». Відправку без оплати записано в історію замовлення.`,
      rights: [changeOrders],
    },
    {
      id: "orders.deliver",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: deliver },
      do: `Покупець забрав посилку — «${deliver.text}».`,
      expect: `Поки гроші не записані, у блоці «${paymentBlock.text}» і в шапці картки — «${debt.text}».`,
      rights: [changeOrders],
    },
    {
      id: "orders.debt",
      route: "/orders",
      entry: "/orders",
      target: { role: "checkbox", label: debtChip },
      do: `Хто ще не розрахувався: на екрані замовлень «${filtersButton.text}» → «${signals.text}» → «${debtChip.text}» → показати.`,
      expect: `У списку лише отримані покупцями замовлення, за які гроші ще не надійшли.`,
    },
    {
      id: "orders.receipt",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: receipt },
      do: `Нова Пошта переказала гроші — у блоці «${paymentBlock.text}» «${receipt.text}» → «${receiptNp.text}», сума вже підставлена → «${receiptSubmit.text}». Статус оплати руками не ставлять: його рахує система із записаних грошей.`,
      expect: `Оплата — «${paid.text}», «${debt.text}» зник, і замовлення більше не потрапляє у фільтр «${debtChip.text}».`,
      rights: [changeOrders],
    },
    {
      id: "orders.pickup",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: pickupReady },
      do: `«${pickup.text}»: замість «${ship.text}» — «${pickupReady.text}», ТТН не потрібна. Покупець платить на точці: «${receipt.text}» → «${receiptAtPoint.text}», потім «${deliver.text}».`,
      expect: `До запису блок «${paymentBlock.text}» показує «${pickupDue.text}», після — «${paid.text}».`,
      rights: [changeOrders],
    },
  ],
};
