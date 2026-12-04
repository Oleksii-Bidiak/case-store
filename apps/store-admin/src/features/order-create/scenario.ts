import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц4 «Телефонне замовлення, копія, скасування» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts` — see `features/return-decide/scenario.ts`. It lives here because
 * the phone order is the scenario's first action; the later steps walk the
 * order card by its own names.
 *
 * Every on-screen name comes from the dictionary through `ui(...)`. The order
 * STATUS names are not in the dictionary (`entities/order/status-label.ts`
 * holds them), so cancelling and restoring name the «Змінити статус» menu,
 * never the status picked in it.
 */

// Steps 1–2 — the phone order and its buyer link.
const createCta = ui("orders", "createCta");
const tabNew = ui("orders", "tabNew");
const customerBlock = ui("orderCreate", "customerHeading");
const modeGuest = ui("orderCreate", "modeGuest");
const modeAccount = ui("orderCreate", "modeAccount");
const itemsBlock = ui("orderCreate", "itemsHeading");
const itemsAdd = ui("orderCreate", "itemsAdd");
const deliveryBlock = ui("orderCreate", "addressHeading");
const paymentNotes = ui("orderCreate", "paymentHeading");
const submit = ui("orderCreate", "submit");
const created = ui("orderCreate", "createdHeading");
const openOrder = ui("orderCreate", "createdOpenOrder");
const leaveTitle = ui("canon", "unsavedLeaveTitle");

// Step 3 — the copy.
const copyAction = ui("orders", "copyAction");
const copyCancel = ui("orderCreate", "copyCancelOriginal", "#…");
const replacedBy = ui("orders", "replacedBy");

// Steps 4–7 — cancel, money back, the refused parcel, restore.
const changeStatus = ui("orders", "updateStatus");
const menuAllowed = ui("orderStatus", "menuAllowed");
const paymentBlock = ui("orderMoney", "heading");
const payout = ui("orderMoney", "payoutAction");
const payoutHow = ui("orderMoney", "payoutMethodLegend");
const reason = ui("orderMoney", "reasonLabel");
const payoutSubmit = ui("orderMoney", "payoutSubmit", "…");
const payoutDone = ui("orderMoney", "payoutToast");
const refunded = ui3("orderStatus", "paymentLabels", "REFUNDED");
const parcelReturn = ui("orders", "parcelReturnAction");
const parcelConfirm = ui("orders", "parcelReturnConfirm");
const parcelDone = ui("orders", "parcelReturnDone");
const parcelNote = ui("orderStatus", "parcelReturnedHistoryNote");
const parcelRefusal = ui("orders", "parcelRefusalAction");
const parcelRefusalReason = ui("orders", "parcelRefusalReasonLegend");
const parcelRefusalSubmit = ui("orders", "parcelRefusalSubmit");
const parcelReturning = ui("orders", "parcelReturningChip");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const changeOrders = {
  permission: PERM.ordersWrite,
  phrase: "змінювати статуси та ТТН",
};
const refundMoney = {
  permission: PERM.paymentsRefund,
  phrase: "повертати гроші",
};

export const PHONE_SCENARIO: Scenario = {
  id: "phone",
  title: "Телефонне замовлення, копія, скасування",
  summary:
    "Прийняти замовлення по телефону, змінити його склад через копію, скасувати, повернути гроші й відновити помилково скасоване.",
  steps: [
    {
      id: "phone.create",
      route: "/orders/new",
      entry: "/orders",
      target: { role: "button", label: submit },
      do: `«${createCta.text}» на екрані замовлень. «${customerBlock.text}»: вкладка «${modeGuest.text}» — телефон та ім'я, або «${modeAccount.text}» — знайдіть клієнта. «${itemsBlock.text}»: пошук → «${itemsAdd.text}». Далі «${deliveryBlock.text}» і «${paymentNotes.text}» → «${submit.text}».`,
      expect: `Відкривається «${created.text}». Ціни беруться з каталогу, вручну їх не змінюють. Якщо піти з напівзаповненої форми, панель спитає «${leaveTitle.text}»`,
      rights: [changeOrders],
    },
    {
      id: "phone.created",
      route: "/orders/new",
      entry: "/orders",
      target: { role: "button", label: openOrder },
      do: `На екрані «${created.text}» — посилання для покупця: надішліть його, і він побачить замовлення без реєстрації. Посилання показується лише раз — нове видають з картки замовлення. Потім «${openOrder.text}».`,
      expect: `Відкривається картка нового замовлення; воно — у вкладці «${tabNew.text}».`,
    },
    {
      id: "phone.copy",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "link", label: copyAction },
      do: `Склад замовлення після створення не змінюють. Потрібні інші товари — на картці «${copyAction.text}»: покупець, доставка й позиції переносяться за поточними цінами, промокод — ні. Поки оригінал не відправлено, позначка «${copyCancel.text}» уже стоїть. Змініть, що треба → «${submit.text}».`,
      expect: `Копію створено, а оригінал скасовано — на ньому «${replacedBy.text}» з номером копії. Товар оригіналу перейшов у копію, сплачене за ним — теж.`,
      rights: [changeOrders],
    },
    {
      id: "phone.cancel",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: changeStatus },
      do: `Окремої кнопки скасування немає: на картці «${changeStatus.text}» → у «${menuAllowed.text}» — червоний пункт скасування.`,
      expect: `Статус змінюється одразу, без підтвердження. Якщо замовлення ще не відправлене, товар сам повертається на склад, а використання промокоду — покупцю. На оплаченому в блоці «${paymentBlock.text}» з'являється «${payout.text}».`,
      rights: [changeOrders],
    },
    {
      id: "phone.refund",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: payout },
      do: `Скасоване, але оплачене: блок «${paymentBlock.text}» → «${payout.text}» → «${payoutHow.text}» → сума (уже підставлена, можна менше) → «${reason.text}» → «${payoutSubmit.text}».`,
      expect: `З'являється «${payoutDone.text}», оплата — «${refunded.text}». Коли повертати вже нічого, кнопки немає.`,
      rights: [refundMoney],
    },
    {
      id: "phone.parcel",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: parcelReturn },
      // The target stays «Посилку повернуто на склад»: the walk opens the card
      // of an order that is already cancelled after shipping.
      do: `Покупець відмовився від посилки або не забрав її: на відправленому замовленні «${parcelRefusal.text}» → «${parcelRefusalReason.text}» → «${parcelRefusalSubmit.text}». Замовлення скасовано, на картці — «${parcelReturning.text}»; товар сам на склад не повертається — посилка ще в дорозі. Коли вона повернулась, «${parcelReturn.text}» → «${parcelConfirm.text}».`,
      expect: `З'являється «${parcelDone.text}», а в історії — «${parcelNote.text}». Це робиться один раз; якщо на замовлення є заявка на повернення, залишок повертають через неї.`,
      rights: [changeOrders],
    },
    {
      id: "phone.restore",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: changeStatus },
      do: `Скасували помилково: на скасованому замовленні «${changeStatus.text}» → один зі статусів до відправки.`,
      expect: `Замовлення знову в роботі: товар і промокод зарезервовано заново. Не вийде, якщо гроші вже повернено, товару не вистачає або ліміт промокоду вичерпано — тоді «${copyAction.text}».`,
      rights: [changeOrders],
    },
  ],
};
