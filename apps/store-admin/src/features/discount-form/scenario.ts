import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц6 «Промокод і головна під акцію» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts` — see `features/return-decide/scenario.ts`. It lives here because
 * the promo code is the scenario's first action; the banner and carousel
 * steps walk their own screens by their own names.
 *
 * Every on-screen name comes from the dictionary through `ui(...)`.
 */

// Steps 1–3 — the promo code, on the panel and on the storefront.
const navDiscounts = ui("nav", "discounts");
const discountsAdd = ui("discounts", "add");
const code = ui("discountForm", "code");
const generate = ui("discountForm", "generate");
const discountType = ui("discountForm", "type");
const discountValue = ui("discountForm", "value");
const minSpend = ui("discountForm", "minSpend");
const maxRedemptions = ui("discountForm", "maxRedemptions");
const perUser = ui("discountForm", "perUserLimit");
const startsAt = ui("discountForm", "startsAt");
const expiresAt = ui("discountForm", "expiresAt");
const showOnPromo = ui("discountForm", "showOnPromoPage");
const active = ui("discountForm", "active");
const discountSubmit = ui("discounts", "createSubmit");
const discountCreated = ui("discounts", "toastCreated");
const onPromoPage = ui("discounts", "onPromoPage");
const exhausted = ui("discounts", "statusExhausted");

// Step 4 — the banner.
const navBanners = ui("nav", "banners");
const bannersAdd = ui("banners", "add");
const placement = ui("bannerForm", "placement");
const hero = ui3("bannerForm", "placements", "HERO_SLIDE");
const tiles = ui3("bannerForm", "placements", "PROMO_TILE");
const promoBanner = ui3("bannerForm", "placements", "PROMO_BANNER");
const bar = ui3("bannerForm", "placements", "ANNOUNCEMENT_BAR");
const bannerTitle = ui("bannerForm", "title");
const bannerStatus = ui("bannerForm", "status");
const bannerPublished = ui("bannerForm", "statusPublished");
const bannerSubmit = ui("banners", "createSubmit");
const bannerCreated = ui("banners", "toastCreated");
const contentMap = ui("nav", "contentMap");

// Steps 5–7 — the carousel and its place on the homepage.
const navCarousels = ui("carousels", "navLabel");
const carouselsAdd = ui("carousels", "add");
const carouselTitle = ui("carouselForm", "title");
const source = ui("carouselForm", "source");
const manual = ui3("carouselForm", "sourceOptions", "MANUAL");
const itemAdd = ui("carouselItems", "addLabel");
const carouselSubmit = ui("carousels", "createSubmit");
const carouselCreated = ui("carousels", "toastCreated");
const draft = ui3("carousels", "statusLabels", "DRAFT");
const publish = ui("carousels", "publish");
const published = ui("carousels", "toastPublished");
const homeTrap = ui("carousels", "homeTrap");
const addToHome = ui("carousels", "addToHome");
const homeMode = ui("carouselToHome", "modeLabel");
const asBlock = ui("carouselToHome", "asBlock");
const asTab = ui("carouselToHome", "asTab");
const homePosition = ui("carouselToHome", "positionLabel");
const homeSubmit = ui("carouselToHome", "submit");
const colHome = ui("carousels", "colHome");
const navHome = ui("nav", "home");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const editPromo = {
  permission: PERM.discountsWrite,
  phrase: "керувати промокодами та знижками",
};
const editBanners = {
  permission: PERM.bannersWrite,
  phrase: "керувати банерами",
};
const editCarousels = {
  permission: PERM.carouselsWrite,
  phrase: "керувати каруселями",
};
/** The section help does not word `home:write` anywhere yet. */
const editHome = {
  permission: PERM.homeWrite,
  phrase: "змінювати блоки головної",
};

export const PROMO_SCENARIO: Scenario = {
  id: "promo",
  title: "Промокод і головна під акцію",
  summary:
    "Створити промокод і показати його на сторінці «Акції», додати банер і поставити добірку товарів на головну.",
  steps: [
    {
      id: "promo.create",
      route: "/discounts/new",
      entry: "/discounts",
      target: { role: "button", label: discountSubmit },
      do: `«${navDiscounts.text}» → «${discountsAdd.text}»: «${code.text}» (або «${generate.text}»), «${discountType.text}», «${discountValue.text}». Обмеження — «${minSpend.text}», «${maxRedemptions.text}», «${perUser.text}»; «${startsAt.text}» і «${expiresAt.text}» — за київським часом, порожнє — без обмеження. Перемикач «${showOnPromo.text}» спершу вимкнений: увімкніть, якщо код для всіх → «${discountSubmit.text}».`,
      expect: `З'являється «${discountCreated.text}», код у списку; з перемикачем — з позначкою «${onPromoPage.text}». У кошику код діє одразу, поки «${active.text}» увімкнено.`,
      rights: [editPromo],
    },
    {
      id: "promo.storefront",
      route: "/discounts",
      entry: "/discounts",
      surface: "storefront",
      do: `На сайті код з'являється на сторінці «Акції» (/promo) — лише якщо він увімкнений, позначений «${showOnPromo.text}», період уже почався й не скінчився, а ліміт не вичерпано.`,
      expect: `Покупець бачить код і може його скопіювати. Персональні коди (VIP, розсилка) лишайте без позначки — на сторінці їх не буде.`,
    },
    {
      id: "promo.cart",
      route: "/discounts",
      entry: "/discounts",
      surface: "storefront",
      do: `Код вводять у кошику. Гість застосувати його не може — потрібен акаунт; створити його можна під час оформлення.`,
      expect: `Знижка — у кошику й у замовленні. Коли використання скінчились, у списку промокодів — «${exhausted.text}». Скасування замовлення до відправки повертає використання.`,
    },
    {
      id: "promo.banner",
      route: "/banners/new",
      entry: "/banners",
      target: { role: "button", label: bannerSubmit },
      do: `«${navBanners.text}» → «${bannersAdd.text}» → «${placement.text}»: «${hero.text}» і «${tiles.text}» — верх головної, «${promoBanner.text}» — смуга посередині (сайт показує лише перший), «${bar.text}» — над шапкою на всіх сторінках. «${bannerTitle.text}», зображення, «${bannerStatus.text}» → «${bannerSubmit.text}».`,
      expect: `З'являється «${bannerCreated.text}», банер — у своєму місці списку. На сайті він лише з «${bannerStatus.text}» = «${bannerPublished.text}». Карта всіх місць сайту — розділ «${contentMap.text}».`,
      rights: [editBanners],
    },
    {
      id: "promo.carousel",
      route: "/carousels/new",
      entry: "/carousels",
      target: { role: "button", label: carouselSubmit },
      do: `«${navCarousels.text}» → «${carouselsAdd.text}» → «${carouselTitle.text}», «${source.text}» = «${manual.text}» → пошук товару → «${itemAdd.text}» (порядок у списку — порядок на сайті) → «${carouselSubmit.text}».`,
      expect: `З'являється «${carouselCreated.text}», карусель у списку — поки «${draft.text}».`,
      rights: [editCarousels],
    },
    {
      id: "promo.publish",
      route: "/carousels",
      entry: "/carousels",
      target: { role: "menuitem", label: publish },
      do: `У списку каруселей — меню «⋯» рядка → «${publish.text}».`,
      expect: `З'являється «${published.text}». Але на головній її ще немає: у рядку — «${homeTrap.text}».`,
      rights: [editCarousels],
    },
    {
      id: "promo.home",
      route: "/carousels",
      entry: "/carousels",
      target: { role: "button", label: homeSubmit },
      do: `У рядку каруселі «${addToHome.text}» → «${homeMode.text}»: «${asBlock.text}» або «${asTab.text}», «${homePosition.text}» → «${homeSubmit.text}».`,
      expect: `Попередження в рядку зникло, у колонці «${colHome.text}» — місце каруселі. Порядок блоків змінюють на екрані «${navHome.text}».`,
      rights: [editHome],
    },
  ],
};
