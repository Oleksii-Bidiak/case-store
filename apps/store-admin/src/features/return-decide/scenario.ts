import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц5 «Повернення з виплатою, заміна й ремонт» (B-14, TASK-2525/2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts`: the admin shell's help sheet imports the data, and must not drag
 * the decide form's UI into its bundle. Same for the Playwright spec, which
 * walks these very steps (`e2e/admin-scenarios.spec.ts`).
 *
 * Every on-screen name comes from the dictionary through `ui(...)`; the step
 * texts around them are written here, like the section help keeps its
 * per-route content out of `dictionary.ts`.
 */

const createAction = ui("returns", "createAction");
const createSubmit = ui("returns", "createSubmit");
const returnsForOrder = ui("orders", "returnsForOrder");
const decideHeading = ui("returns", "decideHeading", false);
const refund = ui("returns", "decisionREFUND");
const replacement = ui("returns", "decisionREPLACEMENT");
const repair = ui("returns", "decisionREPAIR");
const reject = ui("returns", "decisionREJECT");
const decideSubmit = ui("returns", "decideSubmit");
const moneyCard = ui("returnMoney", "heading");
const awaitingGoods = ui("returnMoney", "awaitingGoods");
const paymentBlock = ui("orderMoney", "heading");
const owedOnOrder = ui("orderMoney", "owedToCustomer", "…");
const owedOnReturn = ui("returnMoney", "owedToCustomer", "…");
const nextStep = ui("returns", "resolveHeading");
const markReceived = ui("returns", "markReceived");
const statusReceived = ui("returns", "statusRECEIVED");
const statusRefunded = ui("returns", "statusREFUNDED");
const payout = ui("orderMoney", "payoutForReturnAction");
const partiallyRefunded = ui3(
  "orderStatus",
  "paymentLabels",
  "PARTIALLY_REFUNDED",
);
const fullyRefunded = ui3("orderStatus", "paymentLabels", "REFUNDED");
const reverse = ui("orderMoney", "reverseAction");
const reversedChip = ui("returnMoney", "reversedChip");
const journal = ui("orderMoney", "journalHeading");
const repairHeading = ui("returns", "repairHeading");
const repairFirstStep = ui(
  "returns",
  "repairSubmit",
  ui("returns", "repairStepACCEPTED").text,
);
const repairAnyStep = ui("returns", "repairSubmit", "…");
const unrepairable = ui("returns", "repairResultUNREPAIRABLE");
// TASK-2049: «Заміна із заліком».
const replacementCreate = ui("returns", "replacementCreate");
const replacementCredit = ui("returnMoney", "replacementCreditLabel");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const processReturns = {
  permission: PERM.returnsWrite,
  phrase: "опрацьовувати повернення",
};
const refundMoney = {
  permission: PERM.paymentsRefund,
  phrase: "повертати гроші",
};
const readOrders = {
  permission: PERM.ordersRead,
  phrase: "переглядати замовлення",
};
const correctMoney = {
  permission: PERM.paymentsCorrect,
  phrase: `виправляти помилкову мітку «${fullyRefunded.text}»`,
};

export const RETURNS_SCENARIO: Scenario = {
  id: "returns",
  title: "Повернення з виплатою, заміна й ремонт",
  summary: `Від заявки до виплати: рішення, отримання товару, гроші за заявкою й сторно помилкового запису. Гілки «${replacement.text}» і «${repair.text}» — на тому самому екрані.`,
  steps: [
    {
      id: "returns.create",
      route: "/orders/[id]",
      entry: "/orders",
      target: { role: "button", label: createAction },
      do: `Заявку подає покупець зі свого кабінету на сайті — або ви з картки замовлення: на відправленому чи доставленому замовленні «${createAction.text}» → позиції й кількість → «${createSubmit.text}».`,
      expect: `Заявка з'явилась у блоці «${returnsForOrder.text}» картки замовлення. Статус замовлення не змінився.`,
      rights: [processReturns, readOrders],
    },
    {
      id: "returns.decide",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "heading", label: decideHeading },
      do: `На заявці «${decideHeading.text}»: «${refund.text}», «${replacement.text}», «${repair.text}» або «${reject.text}» → «${decideSubmit.text}». Для «${reject.text}» потрібна причина — її бачить покупець.`,
      expect: `Рішення збережено. Після «${refund.text}» картка «${moneyCard.text}» каже: «${awaitingGoods.text}» А в блоці «${paymentBlock.text}» замовлення вже видно «${owedOnOrder.text}» — це борг магазину, платити ще рано.`,
      rights: [processReturns],
    },
    {
      id: "returns.receive",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "button", label: markReceived },
      do: `«${nextStep.text}»: коли посилка прийде й ви її перевірите, лишіть галочку повернення товару на склад (зніміть, якщо товар пошкоджений) → «${markReceived.text}».`,
      expect: `Заявка — «${statusReceived.text}», товар повернувся на склад (це спрацьовує один раз). Лише тепер у «${moneyCard.text}» з'являється «${owedOnReturn.text}» і кнопка «${payout.text}».`,
      rights: [processReturns],
    },
    {
      id: "returns.payout",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "button", label: payout },
      do: `Гроші виплачують на заявці, у картці «${moneyCard.text}», а не в блоці «${paymentBlock.text}» замовлення: «${payout.text}» → спосіб і сума (можна частинами) → підтвердіть.`,
      expect: `Коли виплати покрили суму, заявка сама стає «${statusRefunded.text}». Оплата замовлення — «${partiallyRefunded.text}» або «${fullyRefunded.text}».`,
      rights: [refundMoney, processReturns],
    },
    {
      id: "returns.reverse",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "button", label: reverse },
      do: `Помилкову виплату не видаляють: у її рядку «${reverse.text}» → причина → підтвердіть.`,
      expect: `Виплата лишається закресленою з позначкою «${reversedChip.text}»; сам запис сторно — у «${journal.text}» замовлення. Заявка знову «${statusReceived.text}», і «${owedOnReturn.text}» повертається.`,
      rights: [correctMoney],
    },
    {
      id: "returns.replace",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "radio", label: replacement },
      do: `Гілка «${replacement.text}»: «${decideHeading.text}» → «${replacement.text}» → «${decideSubmit.text}», а коли товар прийде — «${markReceived.text}». Заміну оформлюють окремим замовленням: «${replacementCreate.text}».`,
      expect: `У картці «${moneyCard.text}» — «${replacementCredit.text}» без кнопки «${payout.text}»: за заміною гроші не повертають, сума йде в оплату замовлення на заміну.`,
      rights: [processReturns],
    },
    {
      id: "returns.repair",
      route: "/returns/[id]",
      entry: "/returns",
      target: { role: "button", label: repairFirstStep },
      do: `Гілка «${repair.text}»: після цього рішення з'являється картка «${repairHeading.text}» — чотири кроки по черзі, кожен кнопкою «${repairAnyStep.text}».`,
      expect: `Крок записано в картці «${repairHeading.text}». Якщо сервіс відповів «${unrepairable.text}» — змініть рішення на «${replacement.text}» або «${refund.text}» з причиною.`,
      rights: [processReturns],
    },
  ],
};
