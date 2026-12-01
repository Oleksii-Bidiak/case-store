import { PERM } from "@/entities/permission";
import { ui, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц1 «Запуск магазину з нуля» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts` — see `features/return-decide/scenario.ts`. It lives here because
 * the contacts are the first thing the launch asks for; the later steps walk
 * through the SEO, pages and delivery screens by their own names.
 *
 * Every on-screen name comes from the dictionary through `ui(...)`.
 */

// Step 1 — contacts.
const navContacts = ui("nav", "siteContact");
const email = ui("siteContactForm", "email");
const phone = ui("siteContactForm", "phone");
const hours = ui("siteContactForm", "workingHours");
const dayOpen = ui("siteContactForm", "workingHoursOpen");
const copyMonday = ui("siteContactForm", "copyMonday");
const contactsSubmit = ui("siteContactForm", "submit");
const contactsSaved = ui("siteContact", "toastUpdated");
const unsaved = ui("canon", "unsavedChanges", "…");
const discard = ui("canon", "discardChanges");
const leaveTitle = ui("canon", "unsavedLeaveTitle");

// Step 2 — the store's name and logo.
const navSeo = ui("nav", "seoSettings");
const storeSection = ui("seoSettingsForm", "sectionStore");
const siteName = ui("seoSettingsForm", "siteName");
const seoSubmit = ui("seoSettingsForm", "submit");
const seoSaved = ui("seoSettings", "toastUpdated");
const logoUpload = ui("storeLogo", "upload");
const logoReplace = ui("storeLogo", "replace");

// Step 3 — legal pages.
const navPages = ui("nav", "pages");
const tabLegal = ui("pages", "tabLegal");
const save = ui("common", "save");
const pageSaved = ui("pages", "toastUpdated");

// Steps 4–5 — delivery and pickup points.
const navDelivery = ui("nav", "delivery");
const np = ui("deliverySettingsForm", "npTitle");
const pickup = ui("deliverySettingsForm", "pickupTitle");
const courier = ui("deliverySettingsForm", "courierTitle");
const other = ui("deliverySettingsForm", "otherTitle");
const courierCity = ui("deliverySettingsForm", "courierCity");
const courierPrice = ui("deliverySettingsForm", "courierPrice");
const deliverySubmit = ui("deliverySettingsForm", "submit");
const deliverySaved = ui("deliverySettings", "toastUpdated");
const allOff = ui("deliverySettingsForm", "allOffTitle");
const addPoint = ui("pickupPoints", "add");
const pointDialog = ui("pickupPointForm", "createTitle");
const pointName = ui("pickupPointForm", "name");
const pointCity = ui("pickupPointForm", "city");
const pointAddress = ui("pickupPointForm", "address");
const pointActive = ui("pickupPointForm", "isActive");
const pointSubmit = ui("pickupPointForm", "submit");
const pointSaved = ui("pickupPointForm", "toastCreated");
const pointShown = ui("pickupPoints", "statusActive");

// Step 6 — payment.
const payOnDelivery = ui("orderCreate", "methodOnDelivery");
const payCard = ui("orderCreate", "methodOnline");
const payParts = ui("orderCreate", "methodInstallments");

// Step 7 — the first order.
const navOrders = ui("nav", "orders");
const tabNew = ui("orders", "tabNew");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const editContacts = {
  permission: PERM.settingsContacts,
  phrase: "змінювати контакти магазину",
};
const editSeo = {
  permission: PERM.settingsSeo,
  phrase: "змінювати SEO-налаштування",
};
const editPages = {
  permission: PERM.pagesWrite,
  phrase: "створювати й змінювати сторінки",
};
const editDelivery = {
  permission: PERM.settingsDelivery,
  phrase: "змінювати налаштування доставки",
};
const readOrders = {
  permission: PERM.ordersRead,
  phrase: "переглядати замовлення",
};

export const LAUNCH_SCENARIO: Scenario = {
  id: "launch",
  title: "Запуск магазину з нуля",
  summary:
    "Що заповнити до першого покупця: контакти, назву й логотип, юридичні сторінки, доставку й точки самовивозу. Наприкінці — пробне замовлення.",
  steps: [
    {
      id: "launch.contacts",
      route: "/settings/contact",
      entry: "/settings/contact",
      target: { role: "button", label: contactsSubmit },
      do: `«${navContacts.text}»: «${email.text}», «${phone.text}» і «${hours.text}» — у кожного дня перемикач «${dayOpen.text}», а «${copyMonday.text}» копіює понеділок. Потім «${contactsSubmit.text}». Після демо-наповнення поля вже містять приклади (support@casestore.ua) — заповнене ще не означає ваше.`,
      expect: `З'являється «${contactsSaved.text}». Поки не збережено, внизу видно «${unsaved.text}» і «${discard.text}», а спроба піти зі сторінки питає «${leaveTitle.text}»`,
      rights: [editContacts],
    },
    {
      id: "launch.store-name",
      route: "/settings/seo",
      entry: "/settings/seo",
      target: { role: "button", label: seoSubmit },
      do: `«${navSeo.text}», розділ «${storeSection.text}»: «${siteName.text}» → «${seoSubmit.text}». Логотип — «${logoUpload.text}» (або «${logoReplace.text}»): картинка зберігається одразу, без кнопки «${seoSubmit.text}».`,
      expect: `З'являється «${seoSaved.text}». Назва йде у вкладку браузера, прев'ю посилань і листи. Напис у самому логотипі змінює розробник.`,
      rights: [editSeo],
    },
    {
      id: "launch.legal",
      route: "/pages",
      entry: "/pages",
      target: { role: "tab", label: tabLegal },
      do: `«${navPages.text}» → вкладка «${tabLegal.text}»: відкрийте кожну сторінку, замініть заглушки в квадратних дужках (як «[ЄДРПОУ або ІПН]») своїми даними → «${save.text}».`,
      expect: `З'являється «${pageSaved.text}». Демо-сторінки вже опубліковані разом із заглушками, і покупці бачать їх у розділі /legal сайту; на чекауті покупець погоджується з офертою й політикою конфіденційності.`,
      rights: [editPages],
    },
    {
      id: "launch.delivery",
      route: "/settings/delivery",
      entry: "/settings/delivery",
      target: { role: "button", label: deliverySubmit },
      do: `«${navDelivery.text}»: увімкніть потрібні способи — «${np.text}», «${pickup.text}», «${courier.text}», «${other.text}». Для «${courier.text}» вкажіть «${courierCity.text}» і «${courierPrice.text}». Потім «${deliverySubmit.text}».`,
      expect: `З'являється «${deliverySaved.text}», на чекауті — лише увімкнені способи. Якщо вимкнути всі, зверху «${allOff.text}», а «${deliverySubmit.text}» недоступна.`,
      rights: [editDelivery],
    },
    {
      id: "launch.pickup",
      route: "/settings/delivery",
      entry: "/settings/delivery",
      target: { role: "button", label: addPoint },
      do: `Там само, у ввімкненій картці «${pickup.text}»: «${addPoint.text}» → у вікні «${pointDialog.text}»: «${pointName.text}», «${pointCity.text}», «${pointAddress.text}», «${pointActive.text}» → «${pointSubmit.text}».`,
      expect: `З'являється «${pointSaved.text}», точка в списку — «${pointShown.text}». Точка зберігається одразу, а сам перемикач картки — кнопкою внизу. Без активної точки самовивозу на чекауті немає; одна точка обирається сама, з кількох покупець вибирає.`,
      rights: [editDelivery],
    },
    {
      id: "launch.payment",
      route: "/orders/[id]",
      entry: "/orders",
      surface: "server",
      do: `В адмінці оплата не налаштовується. «${payOnDelivery.text}» працює завжди. «${payCard.text}» і «${payParts.text}» вмикає розробник у налаштуваннях сервера — після договору з LiqPay (для частин — ще й з банком).`,
      expect: `На чекауті з'являються ці способи оплати; у картці замовлення видно, як платить покупець.`,
    },
    {
      id: "launch.first-order",
      route: "/orders",
      entry: "/orders",
      target: { role: "tab", label: tabNew },
      do: `Оформіть пробне замовлення на сайті, як покупець. Потім «${navOrders.text}» → вкладка «${tabNew.text}».`,
      expect: `Замовлення на першому місці у вкладці «${tabNew.text}». Далі — сценарій «Замовлення від нового до оплаченого».`,
      rights: [readOrders],
    },
  ],
};
