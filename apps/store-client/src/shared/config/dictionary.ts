// Ukrainian string dictionary for the storefront.
//
// Single-locale (uk) store — every user-facing string lives here so copy stays
// consistent and is translated in one place. Components import `dict` and read
// the relevant slice. Interpolated strings are exposed as small functions.
//
// If multi-locale is ever required, this object's shape already matches a
// next-intl message catalog, so migration is mechanical.

import { deviceFitDict } from "./dict-sections/device-fit";
import { devicePagesDict } from "./dict-sections/device-pages";
import { devicePickerDict } from "./dict-sections/device-picker";
import { searchDeviceDict } from "./dict-sections/search-device";
import { catalogMenuDict } from "./dict-sections/catalog-menu";
import { sheetsDict } from "./dict-sections/sheets";
import { pluralUk } from "./plural";

// Ukrainian labels for the order/payment status enums (TASK-129). Keyed by the
// raw API enum string with a `?? status` fallback at call sites. `PENDING` and
// `REFUNDED` exist in both enums but carry different customer-facing meanings,
// so the two maps are deliberately kept separate — never merge them.
const ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING: "Очікує підтвердження",
  CONFIRMED: "Підтверджено",
  PROCESSING: "В обробці",
  SHIPPED: "Відправлено",
  // TASK-2052: the end of the path is the buyer having it — a parcel and a
  // pickup alike.
  DELIVERED: "Отримано покупцем",
  CANCELLED: "Скасовано",
  REFUNDED: "Повернення коштів",
};

/**
 * SHIPPED on a PICKUP order (TASK-2052, B-12 topic 6). No new enum value: the
 * order is packed and waiting at the point, and «Відправлено» would send the
 * buyer looking for a parcel.
 */
const PICKUP_READY_LABEL = "Готово до видачі";

/**
 * The status of ONE order, worded for how it leaves the shop: a SHIPPED pickup
 * order reads «Готово до видачі», everything else as `ORDER_STATUS_LABELS`
 * (falling back to the raw value). A missing delivery method is the generic word.
 */
function orderStatusLabelFor(
  status: string,
  deliveryMethod?: string | null,
): string {
  if (status === "SHIPPED" && deliveryMethod === "PICKUP") {
    return PICKUP_READY_LABEL;
  }
  return ORDER_STATUS_LABELS[status] ?? status;
}

/**
 * Nova Poshta paid at the branch (TASK-2054, owner decision B-13): the recipient
 * pays NP at its tariff; the estimate is a reference, never part of the total.
 * One wording for the checkout and every order page — the amounts arrive
 * already formatted («95 ₴»), `null` when there is no estimate to show.
 */
const NP_AT_BRANCH = {
  /** The bare estimate — «≈ 95 ₴». */
  approx: (estimate: string) => `≈ ${estimate}`,
  /** The «Доставка» value. */
  value: (estimate: string | null) =>
    estimate
      ? `≈ ${estimate}, оплата у відділенні`
      : "За тарифом Нової Пошти, оплата у відділенні",
  /** Under «Разом», cash on delivery: the branch collects the order AND the delivery. */
  onDeliveryNote: (total: string, estimate: string | null) =>
    `У відділенні сплатите замовлення ${total} і доставку за тарифом Нової Пошти${estimate ? ` (≈ ${estimate})` : ""}`,
  /** Under «Разом», paid by card / instalments / transfer: only the delivery is left. */
  prepaidNote: (estimate: string | null) =>
    estimate
      ? `Доставку (≈ ${estimate}) сплатите у відділенні Нової Пошти`
      : "Доставку сплатите у відділенні Нової Пошти",
  /** Under «Разом»: the note for the order's payment method. */
  note: (
    paymentMethod: string | null | undefined,
    total: string,
    estimate: string | null,
  ) =>
    paymentMethod === "ON_DELIVERY"
      ? NP_AT_BRANCH.onDeliveryNote(total, estimate)
      : NP_AT_BRANCH.prepaidNote(estimate),
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: "Очікує оплати",
  PAID: "Оплачено",
  FAILED: "Помилка оплати",
  // TASK-431. The map falls back to the raw enum for anything it does not know,
  // so a new PaymentStatus that is missing here is not a blank — it is the word
  // PARTIALLY_REFUNDED shown to a customer on their own order page.
  PARTIALLY_REFUNDED: "Частково повернуто",
  REFUNDED: "Кошти повернено",
  // R2 (TASK-2047): a prepayment — part of the total came in, the rest has not.
  PARTIALLY_PAID: "Частково оплачено",
};

export const dict = {
  common: {
    retry: "Спробувати ще раз",
    tryAgain: "Спробувати ще раз",
    goHome: "На головну",
    continueShopping: "Продовжити покупки",
    optional: "(необов'язково)",
    genericError: "Щось пішло не так. Спробуйте ще раз.",
    // Accessible name for overlay close buttons (Dialog / Sheet) — TASK-259-F.
    close: "Закрити",
    // TASK-880 — the segment error boundary (app/error.tsx, inside the layout)
    // and the bare global-error fallback (outside it) share these strings.
    errorTitle: "Щось пішло не так",
    errorBody:
      "Сторінку не вдалося показати. Спробуйте ще раз або поверніться на головну.",
    // The digest Next attaches to a server error — what support matches in logs.
    errorCode: (digest: string) => `Код помилки: ${digest}`,
  },

  // Shared field rules and server field errors (TASK-1984, forms convention
  // Rules 5–6): the defaults of `phoneField`, `emailField` and
  // `applyServerFieldErrors` in `shared/lib`. The phone and email texts are the
  // ones the profile and checkout forms already show.
  forms: {
    phoneInvalid: "Вкажіть коректний номер телефону",
    emailInvalid: "Вкажіть коректний email",
    tooLong: "Задовге значення",
    required: "Обов'язкове поле",
    invalid: "Перевірте це поле",
  },

  nav: {
    primaryAria: "Головне меню",
    accountAria: "Акаунт",
    products: "Товари",
    blog: "Блог",
    cart: "Кошик",
    skipToContent: "Перейти до вмісту",
  },

  header: {
    signIn: "Увійти",
    register: "Реєстрація",
    myAccount: "Кабінет",
    cartAria: "Кошик",
    openMenu: "Відкрити меню",
    menuTitle: "Меню",
    accountTriggerAria: "Кабінет — меню акаунта",
    accountMenuAria: "Меню акаунта",
    searchPlaceholder: "Пошук товарів…",
    searchSubmit: "Шукати",
    // Top announcement bar (TASK-167-A). The number itself is NOT here: it is
    // the admin-managed SiteContactSettings.phone, hidden when unset (TASK-873)
    // — a dictionary number would ring nobody. TASK-1661: no «безкоштовна
    // доставка від 1 000 ₴» — Nova Poshta is never free (B-6 №2).
    announcement:
      "Доставка Новою Поштою по всій Україні · Відправка день у день",
    phoneAria: "Зателефонувати в підтримку",
    // Catalog mega-menu trigger + labelled action cluster.
    catalogButton: "Каталог",
    catalogAria: "Каталог категорій",
    catalogAll: "Усі категорії",
    promoLabel: "Акції",
    wishlistLabel: "Обране",
    cartLabel: "Кошик",
    accountLabel: "Кабінет",
    accountOpenAria: "Відкрити особистий кабінет",
    cartTotalAria: "Сума кошика",
    // TASK-1999 — the guest's way back to an order (/orders/status). The
    // caption is short for the action row; the link's name is the page's.
    orderStatusLink: "Статус замовлення",
    orderStatusCaption: "Статус",
    // TASK-082 — mega-menu second level (desktop flyout + mobile accordion).
    catalogSubcategoriesAria: "Підкатегорії",
    toggleSubcategoriesAria: (name: string) =>
      `Підкатегорії категорії «${name}»`,
    // TASK-413 — the mega-menu footer's second exit. «Усі категорії» lands on
    // the category index; a shopper who wants the goods themselves, not a
    // taxonomy, needs the flat catalogue too.
    catalogAllProducts: "Усі товари",
  },

  // TASK-075 — full-text search (header autocomplete + /search results page).
  search: {
    /** Autocomplete input placeholder + accessible names. */
    placeholder: "Пошук товарів…",
    inputAria: "Пошук товарів",
    submitAria: "Виконати пошук",
    /** Autocomplete dropdown states. */
    loading: "Пошук…",
    empty: "Нічого не знайдено",
    /** Results page heading (with / without a query). */
    resultsTitle: (q: string) => `Результати пошуку: «${q}»`,
    resultsTitleEmpty: "Пошук товарів",
    countFound: (n: number) => `Знайдено товарів: ${n}`,
    /** Empty-results state for a non-blank query. */
    emptyHeading: (q: string) => `За запитом «${q}» нічого не знайдено`,
    emptyBody: "Спробуйте інший запит або перегляньте всі товари.",
    /** Prompt shown when the results page is opened without a query. */
    promptHeading: "Почніть пошук",
    promptBody: "Введіть назву товару у рядок пошуку вгорі сторінки.",
    /** Error + browse-all fallback. */
    error: "Не вдалося виконати пошук. Спробуйте пізніше.",
    browseAll: "Переглянути всі товари",
    /** Results pagination. */
    paginationAria: "Навігація сторінками",
    prevPage: "‹ Попередня",
    nextPage: "Наступна ›",
    pageOf: (page: number, total: number) => `${page} / ${total}`,
    /**
     * Blog-article section in the header-search dropdown (TASK-218) — doubles
     * as the visible section heading and the second listbox's aria-label.
     */
    blogSectionLabel: "Статті блогу",
    /**
     * Compact header search below `lg` (TASK-411): the magnifier trigger's
     * accessible name, and the row that turns an empty suggestions popup into
     * a way out — a link to the full results page for what was typed.
     */
    openPanel: "Відкрити пошук",
    showAllResults: (q: string) => `Показати всі результати для «${q}»`,
    /**
     * Primary action of the no-query state on /search (TASK-870) — design-system
     * §6 asks every empty state for one; the field itself is in the header.
     */
    promptCta: "До каталогу",
  },

  footer: {
    // The name is SeoSettings.siteName via resolveSiteName (TASK-546), never a
    // literal — the owner renames the store in /settings/seo.
    rights: (year: number, siteName: string) =>
      `© ${year} ${siteName}. Усі права захищено.`,
    // TASK-2078 — direction В (SiteFooter mockup).
    tagline:
      "Аксесуари для смартфонів, годинників і планшетів — оригінальні, з офіційною гарантією та доставкою по Україні.",
    // The footer's trust strip (TASK-2078). Never «безкоштовно» about delivery
    // (B-12, TASK-1661 / 2053 / 2054): Nova Poshta charges its own tariff. The
    // return window is the homepage's and RETURN_POLICY's — 14 days; a test
    // keeps the two strips in step.
    trustAria: "Наші гарантії",
    trust: [
      { title: "Безпечна оплата", subtitle: "LiqPay або при отриманні" },
      {
        title: "Відправка день у день",
        subtitle: "Нова Пошта по всій Україні",
      },
      { title: "Повернення 14 днів", subtitle: "Обмін або гроші назад" },
      { title: "Офіційна гарантія", subtitle: "Лише оригінальні аксесуари" },
    ],
    // «Мої пристрої» row (TASK-2078): the active device → its hub, none → the picker.
    device: {
      aria: "Мої пристрої",
      activeLead: "Ваш обраний пристрій:",
      more: (count: number) => ` · ще ${count} у списку`,
      hubCta: (device: string) => `Усе для ${device}`,
      myDevices: "Мої пристрої",
      emptyLead: "Оберіть свій пристрій",
      emptyText:
        "— покажемо, що до нього підходить, у каталозі й на сторінках товарів.",
      choose: "Обрати пристрій",
    },
    catalogAllCategories: "Усі категорії",
    buyersTitle: "Покупцям",
    buyersMyDevices: "Мої пристрої",
    companyPromo: "Акції",
    // Said only when the number really is a free line (0 800 …) — a city
    // number is not free to call.
    callsFree: "Дзвінки безкоштовні",
    legalAria: "Правова інформація",
    shopTitle: "Магазин",
    shopAll: "Усі товари",
    supportTitle: "Підтримка",
    supportFaq: "Часті запитання",
    supportReturns: "Повернення та обмін",
    supportContact: "Контакти",
    companyTitle: "Компанія",
    companyAbout: "Про нас",
    companyPrivacy: "Політика конфіденційності",
    companyTerms: "Умови використання",
    contactTitle: "Контакти",
    contactEmail: "support@casestore.ua",
    contactPhone: "+380 44 000 0000",
    contactHours: "Пн–Нд: 9:00 – 20:00",
    paymentsAria: "Способи оплати",
    // Redesigned footer (TASK-167-B).
    catalogTitle: "Каталог",
    catalogAll: "Усі товари",
    catalogWishlist: "Обране",
    infoAbout: "Про нас",
    infoFaq: "Часті запитання",
    /** TASK-483 — публічна форма «номер + телефон» у колонці «Інформація». */
    infoOrderStatus: "Статус замовлення",
    infoBlog: "Блог",
    socialsAria: "Ми в соцмережах",
    payments: ["Visa", "Mastercard", "Apple Pay", "Google Pay", "Privat24"],
    // TASK-834 — the two hubs, so every published page has a way in.
    infoLegalHub: "Усі правові документи",
    infoHelpHub: "Довідка та підтримка",
    // TASK-866 — /contact is the one contact form (owner decision 7.8); the
    // footer is the site-wide way in, no header link exists.
    contactFormLink: "Звʼязатися з нами",
  },

  trust: {
    // TASK-1661 — Nova Poshta is never free (B-6 №2); only the courier has a
    // threshold, and its copy names the live amount on the checkout.
    shipping: "Доставка по всій Україні",
    // TASK-873 — 14 days, the statutory window (Закон «Про захист прав
    // споживачів», ст. 9) that RETURN_POLICY, /info, /contact and the seeded
    // «Повернення та обмін» page all state; the footer used to promise 30.
    returns: "Повернення протягом 14 днів",
    secure: "Безпечна оплата",
    support: "Підтримка 24/7",
    // TASK-864 — the trust strip under the cart / checkout summary. Delivery
    // never promises «безкоштовно» there (TASK-881: Nova Poshta charges its own
    // tariff, priced on the checkout), so it says how, not for how much.
    orderDelivery: "Доставка Новою Поштою по всій Україні",
    orderAria: "Наші гарантії",
  },

  hero: {
    heading: "Преміальні аксесуари для телефонів зі швидкою доставкою",
    subtitle:
      "Чохли, зарядні пристрої, захисні скельця та більше — усе необхідне для вашого телефону в одному місці.",
    cta: "Перейти до каталогу",
    ctaSecondary: "Переглянути новинки",
    badge: "Новинки сезону",
    highlights: {
      cases: "Чохли та захист",
      charging: "Швидка зарядка",
      audio: "Аудіо та гаджети",
    },
    ratingBadge: "4.8 середній рейтинг",
  },

  // TASK-162 — homepage redesign. All storefront homepage copy lives here.
  // Slider slides, promo tiles, trust items and social links are static
  // marketing content (no backend); category/product sections read real data.
  home: {
    hero: {
      // Left category rail (reuses real category data; these are labels only).
      allCategories: "Усі категорії",
      sidebarAria: "Категорії товарів",
      // The fallback slides — shown only while the owner has published no
      // HERO_SLIDE banner. `href` targets real routes so CTAs work.
      // Direction В (TASK-2013): the slide tone is a device family or the
      // ink panel, never a hue picked for variety, and the copy promises no
      // discount the store may not be running (the old «−50% до неділі» slide
      // was flagged by the 2026-10-29 content audit). `big` is the display
      // word on the art panel; `icon` its placeholder art until the slide has
      // a picture.
      slides: [
        {
          eyebrow: "Для iPhone",
          title: "Чохли, скло й зарядки для iPhone",
          subtitle:
            "Оберіть модель — покажемо лише те, що їй справді підходить.",
          cta: "Дивитись для iPhone",
          href: "/search?q=iPhone",
          tone: "iphone" as const,
          icon: "smartphone" as const,
          big: "iPhone",
        },
        {
          eyebrow: "Доставка",
          title: "Доставка по всій Україні",
          subtitle:
            "Нова Пошта за тарифом перевізника · відправка день у день · оплата під час отримання.",
          cta: "Переглянути новинки",
          href: "/products?sortBy=createdAt&sortOrder=desc",
          tone: "ink" as const,
          icon: "truck" as const,
          big: undefined,
        },
        {
          eyebrow: "Для Galaxy",
          title: "Аксесуари для Samsung Galaxy",
          subtitle: "Чохли, захисне скло й зарядки — підбір за вашою моделлю.",
          cta: "Дивитись для Galaxy",
          href: "/search?q=Galaxy",
          tone: "galaxy" as const,
          icon: "smartphone" as const,
          big: "Galaxy",
        },
      ],
      // TASK-2013 — the carousel and slide names (WAI-ARIA carousel pattern).
      carouselAria: "Акції магазину",
      slideAria: (n: number, total: number, title: string) =>
        `${n} з ${total}: ${title}`,
      prevSlide: "Попередній слайд",
      nextSlide: "Наступний слайд",
      goToSlide: (n: number) => `Перейти до слайда ${n}`,
      pauseAutoplay: "Призупинити автоперегортання слайдів",
      resumeAutoplay: "Відновити автоперегортання слайдів",
    },

    // TASK-1952 — the active device panel's product rail on the homepage
    // (the cards beside «Усе для …»).
    devicePicksAria: (device: string) => `Товари для ${device}`,

    // TASK-2013 — the «slider + promo tiles» block of the first screen.
    promoAria: "Акції",

    // Static promo tiles beside the slider — the fallback when the owner has
    // published no PROMO_TILE banner. TASK-873: every tile leads to a real page;
    // the «Покупка частинами» and «Trade-in» tiles pointed at `#` (no such page,
    // no trade-in service) and are gone. TASK-2013 (direction В): neutral white
    // tiles with an icon box — the badge and the accent rotation are gone (a
    // hue only means a device family, or a sale the owner picked).
    promoTiles: [
      {
        icon: "percent" as const,
        title: "Розпродаж аксесуарів",
        text: "Чохли, зарядки та захисне скло за зниженою ціною.",
        cta: "Дивитись акцію",
        href: "/promo",
      },
      {
        // TASK-1661 — was «ВІД 1 000 ₴ / Безкоштовна доставка»: a threshold
        // Nova Poshta never had.
        icon: "truck" as const,
        title: "Доставка по всій Україні",
        text: "Відділення й поштомати за тарифом перевізника — відправка день у день.",
        cta: "Умови доставки",
        href: "/info#delivery",
      },
    ],

    // Trust bar — four reassurance items (icon + title + subtitle) under the
    // «Акції» block (Д3-2 Homepage §5). «Відправка», not «Доставка»: the shop
    // sends the same day, the carrier takes its own time. Only the first three
    // are static; the fourth follows the enabled payment methods
    // (`trustPayment`, TASK-2699).
    trustAria: "Чому ми",
    trust: [
      {
        title: "Відправка день у день",
        subtitle: "Нова Пошта по всій Україні",
      },
      {
        title: "Офіційна гарантія",
        subtitle: "Лише оригінальні аксесуари",
      },
      {
        title: "Повернення 14 днів",
        subtitle: "Легкий обмін і повернення",
      },
    ],

    categories: {
      heading: "Категорії",
      viewAll: "Усі розділи",
    },

    // Tabbed product rail. All three tabs are backed by real filters: "Хіти"
    // by the bestselling sort (units sold across PAID orders, TASK-164),
    // "Новинки" by newest-first, "Акційні" by a client-side on-sale filter.
    popular: {
      heading: "Популярне",
      tabs: {
        hits: "Хіти продажів",
        new: "Новинки",
        sale: "Акційні",
      },
      prev: "Прокрутити назад",
      next: "Прокрутити вперед",
      viewAll: "Дивитись усі",
      error: "Не вдалося завантажити товари. Спробуйте пізніше.",
      empty: "Товарів поки немає.",
      /** Tablist name of one TABS block — the page may hold several (TASK-663). */
      tabsAriaFor: (title: string) => `Розділи блоку «${title}»`,
    },

    widePromo: {
      eyebrow: "Тиждень Apple",
      title: "Аксесуари для iPhone",
      subtitle:
        "Оригінальні чохли, зарядки та захист — підбір за вашою моделлю.",
      cta: "Дивитись пропозицію",
      href: "/products",
    },

    recentlyViewed: {
      heading: "Ви переглядали",
      clear: "Очистити історію",
      prev: "Прокрутити назад",
      next: "Прокрутити вперед",
      error: "Не вдалося завантажити переглянуті товари. Спробуйте пізніше.",
    },

    // TASK-2698 — subscribing issues no promo code, so the block promises news,
    // not a discount (owner decision 2026-12-04).
    newsletter: {
      heading: "Новинки й розпродажі першими",
      subtitle:
        "Підпишіться на розсилку — добірки новинок і анонси розпродажів.",
      // The social buttons come from «Контакти магазину» (TASK-741); the old
      // `href: "#"` list here was dead and is gone (TASK-873).
    },

    // TASK-2699 — the fourth «Чому ми» item, picked by the payment methods the
    // deployment actually offers: instalments → card online → on delivery.
    // Never «без переплат»: the bank sets the instalment terms, not the shop.
    trustPayment: {
      installments: {
        title: "Оплата частинами",
        subtitle: "Розстрочка від банку",
      },
      online: {
        title: "Безпечна оплата",
        subtitle: "Картка онлайн або при отриманні",
      },
      onDelivery: {
        title: "Оплата при отриманні",
        subtitle: "На відділенні Нової Пошти",
      },
    },
  },

  // Storefront /blog listing (Claude Design "Blog" import). Post content lives
  // in widgets/blog/model/posts.ts (static seed until the Blog backend — TASK-170).
  blog: {
    breadcrumbHome: "Головна",
    breadcrumb: "Блог",
    // TASK-873 — the neutral badge; with the shop name from «SEO-налаштування»
    // the hub renders `badgeNamed` instead (no more hardcoded «MOBILESTORE»).
    badge: "Журнал",
    heading: "Блог про техніку та ґаджети",
    // TASK-1677 — the store name is the admin's «SEO-налаштування» siteName.
    subtitle: (siteName: string) =>
      `Огляди, гайди й поради від команди ${siteName} — щоб обрати саме те, що потрібно, і вичавити з ґаджета максимум.`,
    searchPlaceholder: "Пошук у блозі…",
    searchAria: "Пошук у блозі",
    categoryFilterAria: "Категорії блогу",
    categories: {
      all: "Усі статті",
      reviews: "Огляди",
      guides: "Гайди",
      news: "Новини",
      tips: "Поради",
      compare: "Порівняння",
    },
    // TASK-833 — the same words as the admin switch that sets it («Головна
    // стаття тижня»), so the editor recognises what they marked.
    featuredBadge: "Головна стаття тижня",
    emptyHeading: "Нічого не знайдено",
    emptyBody: "Спробуйте іншу категорію або уточніть запит.",
    newsletter: {
      heading: "Не пропускайте нові статті",
      // TASK-1677 — named after the resolved siteName, like `blog.subtitle`.
      subtitle: (siteName: string) =>
        `Підписуйтеся на канали ${siteName} — огляди, гайди та знижки першими.`,
      // TASK-873 — the social buttons are the shop's real channels from
      // «Контакти магазину», as on the home page (TASK-741); the old `href: "#"`
      // list with its «скоро запрацюють» toast is gone.
    },
    // Article detail page (/blog/[slug], Article.dc.html import). The body and
    // the author's role/bio come from the API (TASK-170, TASK-554) — there is
    // deliberately no placeholder bio here any more.
    article: {
      shareLabel: "Поділитись:",
      copyAria: "Скопіювати посилання",
      copied: "Посилання скопійовано",
      telegramAria: "Поділитись у Telegram",
      facebookAria: "Поділитись у Facebook",
      tocHeading: "Зміст",
      relatedHeading: "Читайте також",
      // "{read} читання" — e.g. "8 хв читання".
      readSuffix: "читання",
    },
    // TASK-417 — the hub pages properly now (numbered pages, one slice each)
    // instead of growing one ever-longer list, so the old "показати більше"
    // link says what it actually does: it opens the next page.
    nextPageLink: "Наступні статті",
    paginationAria: "Навігація сторінками статей",
    badgeNamed: (name: string) => `Журнал ${name}`,
    // TASK-870 — the empty hub, design-system §6: one line + one primary action.
    // A filter or a search that found nothing offers the whole journal back; a
    // page past the end sends the reader to page 1; a journal with no articles
    // at all has nothing to reset, so the way on is the catalogue.
    emptyResetCta: "Показати всі статті",
    emptyPageHeading: "На цій сторінці статей немає",
    emptyPageBody:
      "Схоже, посилання застаріло — свіжі статті на першій сторінці.",
    emptyPageCta: "До першої сторінки",
    emptyNoneHeading: "Статей поки немає",
    emptyNoneBody:
      "Ми готуємо перші огляди й гайди. А поки — загляньте в каталог.",
    emptyNoneCta: "До каталогу",
  },

  // Admin-authored static/legal pages (/legal + /legal/[slug], Legal.dc.html
  // template). Content comes from the Page backend (TASK-153); chrome copy only.
  legal: {
    breadcrumbHome: "Головна",
    breadcrumbHub: "Правова інформація",
    badge: "ПРАВОВИЙ ДОКУМЕНТ",
    // "{updatedPrefix} {date}" → "Чинна редакція від 12 червня 2026".
    updatedPrefix: "Чинна редакція від",
    print: "Друк / зберегти як PDF",
    tocHeading: "Зміст документа",
    tocAria: "Зміст документа",
    contactHeading: "Залишились питання?",
    contactSubtitle: "Напишіть нам — відповімо протягом робочого дня",
    contactCta: "Звʼязатися",
    // Contacts destination — /contact, the store's single contact form (owner
    // decision 7.8, TASK-866). It used to be the /info Contacts tab, which
    // carried a second copy of the form.
    contactHref: "/contact",
    otherHeading: "Інші правові документи",
    // Legal hub index (/info, LegalHub.dc.html import).
    hub: {
      badge: "ДОКУМЕНТИ",
      heading: "Правова інформація",
      // TASK-1639 — the admin-managed store name (`resolveSiteName(seo)`),
      // never a literal; also the hub's fallback meta description.
      subtitle: (siteName: string) =>
        `Усі офіційні документи ${siteName} в одному місці — політики, умови та гарантії. Оберіть потрібний документ, щоб прочитати повну редакцію.`,
      // "{updatedPrefix} {date}" → "Оновлено 12 черв. 2026".
      updatedPrefix: "Оновлено",
      empty: "Документів поки немає",
      supportHeading: "Не знайшли потрібне?",
      supportSubtitle:
        "Наша підтримка допоможе розібратись із будь-яким документом",
      supportCta: "Звʼязатися з нами",
      // TASK-870 — helper line of the empty hub; its action is `supportCta`.
      emptyBody:
        "Ми готуємо офіційні документи магазину. Поки що підтримка відповість на будь-яке питання про умови, доставку чи гарантію.",
    },
    // TASK-878 — below lg the TOC collapses into one disclosure row.
    // Ukrainian pluralization: 1 розділ, 2–4 розділи, 5+ розділів.
    tocToggle: (n: number) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "розділів";
      if (mod10 === 1 && mod100 !== 11) word = "розділ";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "розділи";
      return `Зміст документа · ${n} ${word}`;
    },
  },

  catalog: {
    categories: "Категорії товарів",
    latestProducts: "Рекомендовані товари",
    allProducts: "Усі товари",
    allProductsSubtitle:
      "Аксесуари для смартфонів на будь-який бюджет — від базових до преміум.",
    categoriesError: "Не вдалося завантажити категорії. Спробуйте пізніше.",
    noCategories: "Категорій поки немає.",
    categoriesAria: "Категорії товарів",
    productsError: "Не вдалося завантажити товари. Спробуйте пізніше.",
    emptyHeading: "Товари не знайдено",
    emptyBody:
      "Спробуйте змінити параметри фільтра або скиньте їх, щоб побачити більше товарів.",
    clearFilters: "Скинути фільтри",
    countFound: (n: number) => `Знайдено товарів: ${n}`,
    // Д3-2 Catalog §3 — the count line under the H1: «{shown} з {N товарів}»
    // (just «{N товарів}» when nothing narrows the category), plus who the
    // device filter is for. Numbers with uk-UA grouping («1 234»).
    countProducts: (n: number) =>
      `${n.toLocaleString("uk-UA")} ${pluralUk(n, "товар", "товари", "товарів")}`,
    countLine: (shown: number, total: number) =>
      shown === total
        ? `${total.toLocaleString("uk-UA")} ${pluralUk(total, "товар", "товари", "товарів")}`
        : `${shown.toLocaleString("uk-UA")} з ${total.toLocaleString("uk-UA")} ${pluralUk(total, "товару", "товарів", "товарів")}`,
    countLineDevice: (line: string, shown: number, device: string) =>
      `${line} ${pluralUk(shown, "підходить", "підходять", "підходять")} до ${device}`,
    countLineAllDevices: (line: string, k: number) =>
      `${line} — для ваших ${k} ${pluralUk(k, "пристрою", "пристроїв", "пристроїв")}`,
    // Below `md` the crumbs give way to one back pill (Catalog §3): «Головна»
    // on «Усі товари», «Каталог» on a top-level category, else the parent.
    backToCatalog: "Каталог",
    backAria: (label: string) => `Назад: ${label}`,
    // TASK-216 — «Показати ще» load-more append between the grid and pagination.
    // Ukrainian pluralization: 1 товар, 2–4 товари, 5+ товарів.
    loadMore: (n: number) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "товарів";
      if (mod10 === 1 && mod100 !== 11) word = "товар";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "товари";
      return `Показати ще ${n} ${word}`;
    },
    loadMoreLoading: "Завантаження…",
    resultsLoading: "Завантаження товарів…",
    loadMoreError: "Не вдалося завантажити більше товарів. Спробуйте ще раз.",
    shownOfTotal: (shown: number, total: number) =>
      `Показано ${shown} з ${total}`,
    // Breadcrumb trail shown above the catalog title.
    breadcrumbHome: "Головна",
    breadcrumbProducts: "Товари",
    // Category-scoped catalog (`/products?category=…`): the mid crumb links to
    // the categories hub, the last crumb is the selected category name.
    breadcrumbCategories: "Категорії",
    categoryFallback: "Категорія",
    categorySubtitle: (name: string) =>
      `Товари з категорії «${name}» — фільтруйте за ціною та сортуйте зручним способом.`,
    // Compatibility landing pages `/catalog/<категорія>/<модель>` (TASK-490,
    // owner decision B-10 §5). Templates, not fixed strings: the page has no
    // copy of its own, it is generated per (категорія × модель) pair. Whatever
    // an admin types into the device model's own SEO fields WINS over these —
    // the template is the floor, not the ceiling.
    //
    // «Чохли» + «iPhone 15 Pro» → «Чохли для iPhone 15 Pro»: the category name
    // is already the nominative plural the shop lists it under, which is the
    // form this phrase needs, so no declension is attempted.
    compatHeading: (categoryName: string, deviceName: string) =>
      `${categoryName} для ${deviceName}`,
    compatSubtitle: (categoryName: string, deviceName: string) =>
      `Усі товари категорії «${categoryName}», сумісні з ${deviceName}. Фільтруйте за ціною, брендом і характеристиками.`,
    // Last crumb of the compat page's breadcrumb trail — the device alone, since
    // the category is the crumb right before it.
    compatBreadcrumb: (deviceName: string) => deviceName,
    // In-catalog keyword search (`/products?search=…`, distinct from /search).
    searchTitle: (q: string) => `Пошук: «${q}»`,
    searchSubtitle: (q: string) => `Результати каталогу за запитом «${q}».`,
    // Catalog pagination a11y labels (TASK-259-F).
    paginationAria: "Навігація сторінками",
    paginationPreviousAria: "Попередня сторінка",
    paginationNextAria: "Наступна сторінка",
    // `/search` results page (TASK-417). It now carries the catalogue's own
    // filter panel, so its chrome lives beside the catalogue's: only the strings
    // the catalogue has no equivalent for are here — the rest of the page's copy
    // stays in the `search` block.
    searchPage: {
      sortAria: "Сортування результатів",
      // Ranked full-text relevance — the engine's own order, which no column
      // can express, and the reason /search does not reuse the catalogue sort.
      sortRelevance: "За релевантністю",
    },
    // TASK-516 — the empty state's reset clears EVERYTHING, category included,
    // while the panel's `filters.clear` deliberately keeps the category (its
    // control is the chips row). Two behaviours, so two names: a screen reader
    // must not meet two identically named buttons that do different things.
    clearAllFilters: "Скинути всі фільтри",
    // TASK-870 — the empty state when there is NO filter to drop (an empty
    // category landing page, an empty compat page): a reset button there would
    // be a no-op, so the primary action leads out to the whole catalogue.
    emptyUnfilteredBody: "Тут поки немає товарів. Загляньте трохи згодом.",
    emptyBrowseAll: "Переглянути всі товари",
  },

  // Info & support hub (/info, Info.dc.html import). Content is static (stub)
  // except Contacts, which uses SiteContactSettings (TASK-154).
  info: {
    breadcrumbHome: "Головна",
    heading: "Інформація та підтримка",
    navAria: "Розділи інформації",
    nav: {
      delivery: "Доставка й оплата",
      warranty: "Гарантія та сервіс",
      faq: "Часті запитання",
      about: "Про нас",
      contacts: "Контакти",
    },
    deliveryHeading: "Доставка",
    deliveryIntro:
      "Відправляємо замовлення день у день при оформленні до 18:00. Нова Пошта — за тарифом перевізника.",
    paymentHeading: "Оплата",
    paymentIntro: "Обирайте зручний спосіб — онлайн або при отриманні.",
    warrantyHeading: "Гарантія та сервіс",
    warrantyIntro: "Уся техніка — офіційна, з гарантією виробника.",
    servicesHeading: "Додаткові сервіси захисту",
    // TASK-1639 — the admin-managed store name, passed down by /info.
    aboutHeading: (siteName: string) => `Ми — ${siteName}`,
    aboutIntro:
      "Інтернет-магазин електроніки, який допомагає українцям обирати техніку без зайвого клопоту. Тільки оригінальні пристрої, офіційна гарантія та чесні ціни.",
    valuesHeading: "Чому обирають нас",
    contactsHeading: "Звʼяжіться з нами",
    contactPhoneLabel: "Телефон",
    contactEmailLabel: "Пошта",
    contactHoursLabel: "Графік",
    messengersLabel: "Ми у месенджерах",
    formHeading: "Напишіть нам",
    formIntro: "Відповідаємо протягом 1 робочого дня.",
    formName: "Ваше імʼя",
    formPhone: "Телефон",
    formEmail: "Email",
    formMessage: "Повідомлення",
    formSubmit: "Надіслати повідомлення",
    formSubmitting: "Надсилаємо…",
    formSent: "Дякуємо! Ми звʼяжемося з вами найближчим часом.",
    formError:
      "Не вдалося надіслати повідомлення. Спробуйте ще раз за хвилину.",
    // TASK-435 — /info/[slug]: admin-authored help pages, rendered in the same
    // document template as /legal/[slug] but under the Info hub.
    docBreadcrumbHub: "Інформація та підтримка",
    docBadge: "ДОВІДКА",
    docOtherHeading: "Інші довідкові сторінки",
    aboutOpenPage: "Відкрити як окрему сторінку",
    // TASK-561 — a real add-on's catalog price; a product may override it, so
    // the card states a starting price.
    servicePriceFrom: (price: string) => `від ${price}`,
    // TASK-560 — the published help pages /info does not render inline.
    pagesHeading: "Довідкові сторінки",
    // TASK-866 — the Contacts section's link card to /contact, the store's
    // single contact form (owner decision 7.8); its heading is `formHeading`.
    contactsFormCardBody:
      "Форма звернення — на сторінці «Звʼязатися з нами». Оберіть тему, за потреби додайте номер замовлення, і менеджер відповість протягом 1 робочого дня.",
    contactsFormCardCta: "Перейти до форми",
    contactsFormCardHref: "/contact",
  },

  // TASK-167-Q — dedicated contact page (/contact, Contact.dc.html). Contact
  // channels/hours/messengers use the real SiteContactSettings (TASK-154);
  // the message form is a stub (no contact-message backend — TASK-177).
  contact: {
    breadcrumbHome: "Головна",
    breadcrumb: "Звʼязатися з нами",
    heading: "Звʼязатися з нами",
    intro:
      "Маєте питання про замовлення, доставку чи товар? Оберіть зручний спосіб — і ми відповімо якнайшвидше.",
    // TASK-311: no invented company metrics here (a "15 хв середня відповідь"
    // badge is an unverifiable claim). These two are the shop's published
    // policies, mirrored from the legal pages.
    stats: [
      { value: "14 днів", label: "на повернення" },
      { value: "12–24 міс.", label: "гарантія виробника" },
    ],
    channels: {
      phoneLabel: "Гаряча лінія",
      phoneNote: "Дзвінки за тарифами вашого оператора",
      emailLabel: "Пошта",
      emailNote: "Відповідь до 1 робочого дня",
      chatLabel: "Онлайн-чат",
      chatValue: "Написати зараз",
      chatNote: "Швидка відповідь у месенджерах",
      hoursLabel: "Графік роботи",
      hoursNote: "За київським часом",
    },
    formHeading: "Напишіть нам",
    formIntro:
      "Заповніть форму — і менеджер звʼяжеться з вами протягом 1 робочого дня.",
    topicLabel: "Тема звернення",
    topics: [
      { key: "order", label: "Замовлення" },
      { key: "delivery", label: "Доставка" },
      { key: "warranty", label: "Гарантія та сервіс" },
      { key: "return", label: "Повернення" },
      { key: "other", label: "Інше" },
    ],
    fieldName: "Ваше імʼя",
    fieldNamePlaceholder: "Олександр",
    fieldPhone: "Телефон",
    fieldPhonePlaceholder: "+380 __ ___ __ __",
    fieldEmail: "Email",
    fieldEmailPlaceholder: "you@example.com",
    fieldOrder: "Номер замовлення",
    fieldOrderOptional: "(необовʼязково)",
    fieldOrderPlaceholder: "#10045",
    fieldMessage: "Повідомлення",
    fieldMessagePlaceholder: "Опишіть ваше питання…",
    consentBefore: "Я погоджуюсь на обробку персональних даних відповідно до ",
    consentLink: "Політики конфіденційності",
    submit: "Надіслати повідомлення",
    submitting: "Надсилаємо…",
    errors: {
      nameRequired: "Вкажіть ваше імʼя (щонайменше 2 символи).",
      phoneRequired: "Вкажіть коректний номер телефону.",
      emailInvalid: "Вкажіть коректний email.",
      messageRequired: "Опишіть ваше питання (щонайменше 10 символів).",
      // TASK-1984: межі довжини — окремі тексти, а не «вкажіть імʼя» на задовге.
      nameMax: "Імʼя — не довше 120 символів.",
      messageMax: "Повідомлення — не довше 5000 символів.",
      orderRefMax: "Номер замовлення — не довше 120 символів.",
      topicMax: "Тема — не довше 60 символів.",
      consentRequired: "Потрібна згода на обробку персональних даних.",
      submitFailed:
        "Не вдалося надіслати повідомлення. Перевірте зʼєднання та спробуйте ще раз.",
      rateLimited:
        "Забагато спроб. Зачекайте хвилину й спробуйте надіслати знову.",
      // TASK-452: окремо від rateLimited — той про 5 спроб/хв з однієї адреси,
      // цей про 1 лист на email за 10 хв, і «зачекайте хвилину» тут брехня.
      cooldown:
        "Ми вже отримали ваше повідомлення з цієї пошти. Відповімо найближчим часом — наступне можна надіслати за 10 хвилин.",
      // TASK-762: скільки РЕАЛЬНО лишилось (з `retryAfterSeconds` API),
      // округлено вгору. `cooldown` вище — запасний текст, коли API не сказав.
      cooldownIn: (minutes: number) =>
        `Ми вже отримали ваше повідомлення з цієї пошти. Відповімо найближчим часом — наступне можна надіслати за ${minutes} хв.`,
    },
    // TASK-452: підпис поля-пастки для ботів. Людина його не бачить і не
    // дістається до нього з клавіатури; текст — на випадок, якщо дістанеться.
    honeypotLabel: "Не заповнюйте це поле",
    sentHeading: "Дякуємо! Повідомлення надіслано",
    sentBody:
      "Ми вже отримали ваш запит і відповімо на вказану пошту найближчим часом.",
    sentAgain: "Надіслати ще одне",
    departmentsHeading: "Відділи",
    // TASK-873 — no per-department mailboxes exist in «Контакти магазину», so
    // each row writes to the shop's one support email with the department as
    // the subject (`departmentWrite`) instead of showing «[email відділу…]».
    departments: [
      {
        key: "sales",
        title: "Відділ продажів",
        desc: "Допомога з вибором і замовленням",
      },
      {
        key: "service",
        title: "Сервіс і гарантія",
        desc: "Ремонт, обмін, повернення",
      },
      {
        key: "b2b",
        title: "Співпраця",
        desc: "Опт, партнерство, реклама",
      },
    ],
    messengersHeading: "Ми у месенджерах",
    messengersIntro: "Швидка відповідь у зручному для вас чаті.",
    messengersEmpty: "Зателефонуйте нам — ми на звʼязку щодня.",
    // TASK-873 — the office card renders only with a real address, which
    // «Контакти магазину» does not store yet (TASK-721); the placeholder
    // address, note and hours that stood here are gone.
    officeHeading: "Офіс",
    officeRoute: "Прокласти маршрут",
    officeMapAria: "Розташування офісу",
    faqHeading: "Можливо, відповідь уже є",
    faqBody: "Перегляньте часті запитання про доставку, оплату та гарантію",
    faqCta: "До частих запитань",
    // TASK-866 — the consent links to the privacy policy itself (the seeded
    // LEGAL page), not to the /legal hub. A renamed slug still lands: the
    // document route 308-redirects old slugs (TASK-435).
    consentHref: "/legal/privacy-policy",
    // TASK-873 — a department row's link: the support email, subject = title.
    departmentWrite: "Написати",
    departmentWriteAria: (title: string) => `Написати: ${title}`,
  },

  notFound: {
    /** Big gradient error code + headline. */
    code: "404",
    heading: "Сторінку не знайдено",
    body: "Можливо, її перемістили або видалили. Перевірте адресу чи поверніться на головну.",
    /** Inline search box (native GET → /search). */
    searchPlaceholder: "Що шукаєте?",
    searchSubmitAria: "Знайти",
    /** Primary / secondary calls to action. */
    home: "На головну",
    catalog: "До каталогу",
    /** Popular-section quick links. */
    popularHeading: "Популярні розділи",
    // TASK-873 — the category chips are the store's real root categories
    // (they were «Смартфони / Ноутбуки / Аудіо», all pointing at /products).
    popular: {
      promo: "Акції",
    },
    /** Shortcut to the category hub when the tree could not be read. */
    allCategories: "Усі категорії",
  },

  // TASK-167-N — Акції (promo) page. Hero copy is static marketing
  // content; coupons are static curated codes (no public discount-list API —
  // TASK-179); deals read real on-sale products; the subscribe form is a stub.
  promo: {
    breadcrumbHome: "Головна",
    breadcrumb: "Акції",
    hero: {
      badge: "Гарячий тиждень",
      heading: "Знижки на аксесуари",
      subtitle: "Актуальні знижки й промокоди тижня.",
      cta: "До знижок",
    },
    couponsHeading: "Промокоди тижня",
    couponCopyAria: (code: string) => `Скопіювати промокод ${code}`,
    couponCopied: (code: string) => `Промокод ${code} скопійовано`,
    couponsError: "Не вдалося завантажити промокоди. Спробуйте пізніше.",
    // Live active-discounts feed → ticket-card view model (TASK-179).
    couponUnitPercent: "на все",
    couponUnitFixed: "гривень",
    couponTitle: "Знижка за промокодом",
    couponMinSpend: (sum: string) => `Мінімальна сума ${sum} ₴`,
    couponExpires: (date: string) => `Діє до ${date}`,
    couponGeneric: "Діє обмежений час",
    dealsHeading: "Товари зі знижкою",
    dealsAll: "Усі",
    dealsEmpty: "Наразі немає товарів зі знижкою в цьому розділі.",
    dealsError: "Не вдалося завантажити товари. Спробуйте пізніше.",
    dealsFilterAria: "Фільтр за категорією",
    // «Показати ще» load-more for the on-sale grid (TASK-179). Ukrainian
    // pluralization: 1 товар, 2–4 товари, 5+ товарів.
    dealsLoadMore: (n: number) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "товарів";
      if (mod10 === 1 && mod100 !== 11) word = "товар";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "товари";
      return `Показати ще ${n} ${word}`;
    },
    dealsLoadMoreLoading: "Завантаження…",
    dealsLoadMoreError:
      "Не вдалося завантажити більше товарів. Спробуйте ще раз.",
    dealsShownOfTotal: (shown: number, total: number) =>
      `Показано ${shown} з ${total}`,
    // The form itself is `newsletterForm`; this block owns only its text.
    // TASK-2698 — no promo code is issued on subscribing, so none is promised.
    newsletter: {
      heading: "Першими дізнавайтесь про знижки",
      subtitle: "Підпишіться — і першими дізнаєтесь про розпродажі та новинки.",
    },
    // TASK-870 — the deals listing with nothing on sale and no filter to drop.
    dealsEmptyHeading: "Зараз немає товарів зі знижкою",
    dealsEmptyBody:
      "Нові знижки з’являться найближчим часом — а поки перегляньте весь каталог.",
    dealsEmptyCta: "До каталогу",
  },

  // Categories hub page (/categories, Categories.dc.html import).
  categories: {
    breadcrumbHome: "Головна",
    navAria: "Розділи категорій",
    descFallback: "Оберіть підкатегорію, щоб переглянути товари цього розділу.",
    emptyHeading: "Категорій поки немає",
    loadError: "Не вдалося завантажити категорії. Спробуйте пізніше.",
    viewAllInCategory: "Переглянути всі товари",
    // Popular brands strip — wired to the real Brand model (TASK-189).
    brandsHeading: "Популярні бренди",
    // TASK-870 — the hub with no active category: crumbs + h1 + empty card.
    heading: "Категорії",
    emptyBody:
      "Розділи каталогу саме оновлюються. Усі товари вже доступні — їх можна переглянути в каталозі.",
    emptyCta: "До каталогу",
  },

  filters: {
    legend: "Фільтри",
    category: "Категорія",
    // TASK-2011 — the category tree in the filter rail («дерево в рейці») and
    // its sheet below `lg`. The tree's first row, linking to every product.
    allCategories: "Усі категорії",
    // The rail panel's small-caps heading — also the tree's nav name.
    categoryTreeTitle: "Категорія",
    // A disclosure beside a node that has children: peek into them in place.
    categoryTreeExpand: (name: string) => `Показати підкатегорії «${name}»`,
    categoryTreeCollapse: (name: string) => `Сховати підкатегорії «${name}»`,
    // Toolbar button below `lg` that opens the tree in a bottom sheet: the
    // current category's children (or the top-level count on «Усі товари»);
    // a leaf has none, so the button names the panel instead.
    subcategoriesButton: (n: number) =>
      n > 0 ? `Підкатегорії · ${n}` : "Категорія",
    // The sheet's footer when the current selection yields nothing.
    subcategoriesNothing: "Нічого не знайдено",
    priceRange: "Ціновий діапазон",
    minPrice: "Мінімальна ціна",
    maxPrice: "Максимальна ціна",
    minPlaceholder: "Від",
    maxPlaceholder: "До",
    sortBy: "Сортування",
    sortPrefix: "Спочатку:",
    // Menu labels (Д3-2 Catalog §5) — each a whole phrase, so /search can
    // list them without the prefix…
    sort: {
      popular: "Спочатку популярні",
      priceAsc: "Спочатку дешевші",
      priceDesc: "Спочатку дорожчі",
      newest: "Спочатку новинки",
    },
    // …and the lowercase value the trigger shows after «Спочатку:»
    // («Спочатку: популярні»), so the word is never said twice.
    sortValue: {
      popular: "популярні",
      priceAsc: "дешевші",
      priceDesc: "дорожчі",
      newest: "новинки",
    },
    clear: "Скинути фільтри",
    clearAll: "Очистити все",
    removeFilter: "Прибрати фільтр",
    filtersButton: "Фільтри",
    // Grid / list results view toggle (listing toolbars, TASK-1958). One pill
    // that names the OTHER view; the word shows from `sm`, the aria-label always.
    viewGrid: "Плиткою",
    viewList: "Списком",
    viewGridAria: "Показати плиткою",
    viewListAria: "Показати списком",
    // Manufacturer (brand) filter card — TASK-189.
    brandTitle: "Виробник",
    allBrands: "Усі виробники",
    // Д3-2 Catalog §12 — the rail's one «Фільтри товарів» panel: sections
    // split by a hairline, each header with «· n» for its selection and a
    // «Скинути» of its own; long option lists show 5 and «Ще N».
    panelAria: "Фільтри товарів",
    sectionSelected: (n: number) => `· ${n}`,
    sectionReset: "Скинути",
    sectionResetAria: (section: string) => `Скинути «${section}»`,
    moreOptions: (n: number) => `Ще ${n}`,
    fewerOptions: "Згорнути",
    // Price filter card + mobile drawer.
    priceTitle: "Ціна, ₴",
    priceSliderAria: "Діапазон цін",
    // TASK-084 — mobile drawer polish: live result count on the sticky "Apply"
    // footer. Ukrainian pluralization mirrors dict.catalog.loadMore's
    // mod10/mod100 rule; n === 0 gets an explicit empty-state label instead.
    mobileApply: (n: number) => {
      if (n === 0) return "Немає товарів за цими фільтрами";
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "товарів";
      if (mod10 === 1 && mod100 !== 11) word = "товар";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "товари";
      return `Показати ${n} ${word}`;
    },
    // Shown on the mobile "Apply" button while the very first count is still in
    // flight (a warm grid cache normally resolves it before the drawer opens).
    mobileApplyPending: "Рахуємо…",
    searchLabel: "Пошук",
    searchPlaceholder: "Пошук товарів…",
    searchAria: "Пошук товарів",
    // Device-compatibility filter (TASK-190) — brand→model cascade.
    deviceTitle: "Сумісний пристрій",
    deviceBrandPlaceholder: "Бренд",
    deviceModelPlaceholder: "Модель",
    deviceBrandAria: "Бренд пристрою",
    deviceModelAria: "Модель пристрою",
    deviceLabel: "Пристрій",
    // Structured-spec facets (TASK-191) — shown only when a category is active.
    specsTitle: "Характеристики",
    specAnyOption: "Будь-яка",
    // TASK-084 — per-section collapse inside the mobile drawer (native <details>).
    sectionToggleAria: (section: string) => `Розгорнути/згорнути «${section}»`,
    // TASK-414 — «Будь-який» clears a device select (until now the cascade could
    // be set but never un-set from its own control).
    deviceAnyOption: "Будь-який",
    // TASK-414 — availability filter (`?inStock=true`, server-side `stock > 0`).
    availabilityTitle: "Наявність",
    inStockOnly: "Тільки в наявності",
    inStockChip: "В наявності",
    // TASK-414 — facets beyond the first few fold behind this toggle.
    moreFacets: (n: number) => `Ще фільтри (${n})`,
    fewerFacets: "Згорнути фільтри",
    // TASK-489 / B-10 §4 — «Силікон (12)». The number is the products behind
    // that value WITH the rest of the selection applied, so it is also what the
    // drawer's «Показати N товарів» will read after ticking it.
    facetCount: (n: number) => `(${n})`,
    // Spoken form of the same number. The digits alone would be announced as a
    // bare "12" glued onto the value's name; this makes the checkbox's
    // accessible name read «Силікон, 12 товарів». Same mod10/mod100 rule as
    // `mobileApply` above.
    facetCountAria: (n: number) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "товарів";
      if (mod10 === 1 && mod100 !== 11) word = "товар";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "товари";
      return `${n} ${word}`;
    },
    // TASK-540 — the `?specs=` caps the API applies (6 facets, 20 values per
    // facet, 600 characters). Shown under the characteristics card while some
    // value cannot be ticked, and linked to those checkboxes via aria-describedby.
    specLimitReached:
      "Досягнуто межі фільтра за характеристиками — зніміть одну з позначок, щоб обрати інше.",
    // TASK-742 — «Зі знижкою» (`?onSale=true`, server-side compareAtPrice > price).
    saleTitle: "Знижки",
    onSaleOnly: "Зі знижкою",
    onSaleChip: "Зі знижкою",
    // TASK-2077 — «З урахуванням моїх пристроїв», the rail's first block. The
    // state is the `?device=` slugs themselves, so a link opens the same way.
    myDevices: {
      title: "Лише те, що підходить до мого пристрою",
      subtitleNoDevice:
        "Оберіть пристрій — і покажемо лише те, що до нього підходить",
      subtitleOff: "Показуємо весь каталог",
      subtitleActive: "Показуємо тільки підходяще до обраного",
      subtitleAll: "Підходить хоча б до одного з ваших пристроїв",
      pickDevice: "Обрати пристрій",
      radiogroupAria: "Для якого пристрою",
      moreDevices: (n: number) => `Ще ${n} — обрати інший`,
      allDevices: (n: number) => `Для всіх моїх · ${n}`,
      // «iPhone 13 · Мама» — the owner's label after the model name.
      deviceName: (name: string, label?: string) =>
        label ? `${name} · ${label}` : name,
      offNote: (name: string) =>
        `Показуємо всі товари, а на картках — чи підходить до ${name}.`,
      // The switch is off, but `?device=` names something the saved list
      // does not explain (the brand → model cascade, a shared or stale link).
      subtitleOther: "Вимкнено — діє інший фільтр за пристроєм",
      otherNote: (name: string) =>
        `Товари вже відфільтровано за пристроєм — див. фільтри над списком. Увімкніть, щоб показати лише сумісне з ${name}.`,
      manage: "Мої пристрої",
      // Spoken count after a radio's name: «iPhone 13, 12 товарів».
      countAria: (n: number) =>
        `${n} ${pluralUk(n, "товар", "товари", "товарів")}`,
      // Active-filter chips above the grid.
      chipFor: (name: string) => `Для ${name}`,
      chipAll: (n: number) => `Для всіх моїх · ${n}`,
      chipOther: (names: string) => `Пристрої: ${names}`,
      chipRemoveAria: "Зняти фільтр за пристроєм",
      // Empty state — the filter is on and nothing in the listing fits.
      emptyHeading: (name: string) => `Для ${name} тут нічого немає`,
      emptyBody: (
        name: string,
        total: number | undefined,
        category: string | undefined,
      ) => {
        const where = category ? `У «${category}»` : "У каталозі";
        const count =
          total === undefined
            ? "є товари"
            : `— ${total} ${pluralUk(total, "товар", "товари", "товарів")}`;
        return `${where} ${count}, але жоден не підходить до ${name}. Подивіться все, що є саме для нього, або вимкніть фільтр.`;
      },
      emptyHub: (name: string) => `Усе для ${name}`,
      emptyShowAll: (total: number | undefined) =>
        total === undefined ? "Показати всі" : `Показати всі ${total}`,
      emptyOtherDevices: "Для ваших інших пристроїв тут є:",
      emptyOtherDevice: (name: string, n: number) => `${name} — ${n}`,
      // Read while the empty state checks the listing without the device.
      emptyLoading: "Перевіряємо, що є в каталозі…",
    },
  },

  product: {
    saleBadge: "Розпродаж",
    newBadge: "Новинка",
    ratingAria: (average: number, count: number) =>
      `Рейтинг ${average.toFixed(1)} з 5 на основі ${count} ${pluralUk(count, "відгук", "відгуки", "відгуків")}`,
    chooseVariant: "Оберіть варіант",
    outOfStock: "Немає в наявності",
    sku: "Артикул:",
    description: "Опис",
    breadcrumbAria: "Навігаційний ланцюжок",
    breadcrumbHome: "Головна",
    breadcrumbProducts: "Товари",
    loadError:
      "На жаль, не вдалося завантажити цей товар. Можливо, він більше недоступний.",
    backToProducts: "Повернутися до каталогу",
    inStockLabel: "В наявності",
    lowStock: "Залишилось мало",
    tabDescription: "Опис",
    tabSpecs: "Характеристики",
    tabReviews: "Відгуки",
    tabDelivery: "Доставка й оплата",
    reviewsSoon: "Відгуки незабаром.",
    specsEmpty: "Характеристики ще не додані.",
    // Structured specs (TASK-191): PDP "Характеристики" table + highlights strip.
    highlightsTitle: "Коротко про товар",
    specBooleanYes: "Так",
    specBooleanNo: "Ні",
    relatedTitle: "Схожі товари",
    relatedPrev: "Попередні товари",
    relatedNext: "Наступні товари",
    // PDP device-compatibility cross-sell rail (TASK-190).
    compatibleTitle: "Сумісні аксесуари",
    codeLabel: "Код:",
    // Gallery image-switch loading overlay (TASK-214).
    imageLoading: "Завантаження зображення…",
    // Gallery thumbnail a11y (TASK-259-F).
    showImageAria: (n: number) => `Показати зображення ${n}`,
    imageThumbnailAlt: (n: number) => `Мініатюра зображення ${n}`,
    // Buy-box secondary actions — no backend yet (express order TASK-178,
    // product compare TASK-085), so both only surface a toast.
    buyOneClick: "Купити в 1 клік",
    oneClickStub: "Оформлення в 1 клік зʼявиться незабаром.",
    compareAria: "Додати до порівняння",
    compareStub: "Порівняння товарів зʼявиться незабаром.",
    // Static reassurance rows inside the buy box.
    buyBoxInfo: {
      delivery: {
        title: "Доставка Новою Поштою",
        // Nova Poshta is never free (B-6 #2): its tariff is priced at
        // checkout for the chosen city (TASK-881).
        text: "За тарифом перевізника · 1–2 дні",
      },
      warranty: {
        title: "Офіційна гарантія",
        // TASK-1639 — the admin-managed store name, passed down by the PDP.
        text: (siteName: string) => `Сервісне обслуговування ${siteName}`,
      },
      returns: { title: "Повернення 14 днів", text: "Без пояснення причин" },
    },
    // "Доставка й оплата" tab — static delivery methods (curated copy).
    deliveryOptions: [
      {
        title: "Нова Пошта",
        text: "За тарифами перевізника",
        price: "",
        free: false,
      },
      {
        title: "Інші способи доставки",
        text: "Доступні способи й точна вартість — під час оформлення",
        price: "",
        free: false,
      },
    ],
    // Full-screen gallery lightbox (TASK-416).
    zoomAria: "Відкрити фото на весь екран",
    lightboxTitle: (name: string) => `Фото товару «${name}»`,
    lightboxPrev: "Попереднє фото",
    lightboxNext: "Наступне фото",
    lightboxCounter: (current: number, total: number) =>
      `${current} з ${total}`,
    // PDP rail arrows name their own rail (TASK-813): with both «Сумісні
    // аксесуари» and «Схожі товари» on one page there are four arrow buttons,
    // and a screen reader must hear four different names.
    railPrev: (title: string) => `${title}: гортати назад`,
    railNext: (title: string) => `${title}: гортати вперед`,
    // Visible chip on the gallery's zoom trigger (TASK-832). Kept a substring
    // of `zoomAria` so the visible label stays inside the accessible name
    // (WCAG 2.5.3 «Label in Name»).
    zoomChip: "На весь екран",
    // Lightbox zoom, thumbnail strip and the visible gesture hint (TASK-521).
    // The hint doubles as the dialog's description, so it names what works in
    // the current state: a pointer or a touch screen, unzoomed or zoomed.
    lightboxZoomToolbar: "Масштаб фото",
    lightboxZoomOut: "Зменшити",
    lightboxZoomIn: "Збільшити",
    lightboxZoomReset: "Скинути масштаб",
    lightboxZoomValue: (percent: number) => `${percent}%`,
    lightboxThumbnails: "Мініатюри",
    lightboxHintPointer: (canStep: boolean) =>
      canStep
        ? "Клік по фото — наблизити · ← → — гортати · Esc — закрити"
        : "Клік по фото — наблизити · Esc — закрити",
    lightboxHintPointerZoomed:
      "Перетягніть, щоб роздивитися · подвійний клік або «Скинути» — назад до 100%",
    lightboxHintTouch: (canStep: boolean) =>
      canStep
        ? "Свайп — гортати · подвійний тап або щипок — наблизити"
        : "Подвійний тап або щипок — наблизити",
    lightboxHintTouchZoomed: "Щипок — масштаб · один палець — панорама",
  },

  reviews: {
    title: "Відгуки",
    outOf: "/ 5",
    // Ukrainian pluralization: 1 відгук, 2–4 відгуки, 5+ відгуків.
    ratingCount: (n: number) => {
      const mod10 = n % 10;
      const mod100 = n % 100;
      let word = "відгуків";
      if (mod10 === 1 && mod100 !== 11) word = "відгук";
      else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20))
        word = "відгуки";
      return `${n} ${word}`;
    },
    empty: "Ще немає відгуків. Будьте першим, хто залишить відгук!",
    loading: "Завантаження відгуків…",
    loadError: "Не вдалося завантажити відгуки.",
    noComment: "Без коментаря",
    verifiedPurchase: "Підтверджена покупка",
    anonymous: "Покупець",
    // The SHOP's answer under a review (TASK-446). Deliberately impersonal: the
    // storefront shows that the shop replied, never which employee wrote it.
    shopReply: "Відповідь магазину",
    // Submit form
    leaveReview: "Залишити відгук",
    loginToReview: "Увійдіть, щоб залишити відгук",
    loginLink: "Увійти",
    ratingLabel: "Ваша оцінка",
    ratingRequired: "Будь ласка, оберіть оцінку",
    starAria: (n: number) => `${n} з 5 зірок`,
    commentLabel: "Коментар (необов'язково)",
    commentMax: "Коментар не може перевищувати 1000 символів",
    // TASK-1984: 429 від ReviewSubmissionThrottle — власний текст, не «не вдалося».
    rateLimited: "Забагато спроб. Зачекайте хвилину й спробуйте знову.",
    commentPlaceholder: "Поділіться враженнями про товар…",
    submitReview: "Надіслати відгук",
    submitting: "Надсилаємо…",
    submitSuccess: "Дякуємо! Ваш відгук надіслано на модерацію.",
    submitError: "Не вдалося надіслати відгук. Спробуйте ще раз.",
    alreadyReviewed: "Ви вже залишили відгук на цей товар.",
    // ── Editing the text of a rating already left (TASK-446, decision 5) ──────
    // The rating is a one-shot act; only the TEXT can be added or rewritten, so
    // the copy explains the locked control instead of showing a mute disabled
    // one, and warns about re-moderation BEFORE the author presses save.
    yourReview: "Ваш відгук",
    ratingLocked: "Оцінку змінити не можна — редагувати можна лише текст.",
    textLabel: "Ваш текст",
    addTextHint:
      "Ви вже поставили оцінку. Додайте текст — після модерації він з'явиться серед відгуків.",
    textPending:
      "Текст на модерації — він з'явиться у відгуках після перевірки.",
    textApproved: "Текст опубліковано.",
    textRejected:
      "Текст не пройшов модерацію і не опублікований. Ви можете переписати його та надіслати ще раз.",
    editResetsModeration: "Після збереження текст знову піде на модерацію.",
    saveText: "Зберегти текст",
    saving: "Зберігаємо…",
    updateSuccess: "Дякуємо! Текст надіслано на модерацію.",
    updateError: "Не вдалося зберегти текст. Спробуйте ще раз.",
  },

  addToCart: {
    idle: "Додати до кошика",
    buy: "Купити",
    adding: "Додаємо…",
    // Success is a TOAST, never a button label (TASK-409): a mutation's
    // `isSuccess` never clears, so a button that wears it freezes on «Додано ✓».
    added: "Додано ✓",
    error: "Не вдалося додати товар. Спробуйте ще раз.",
    // Mirrors dict.product.outOfStock; kept in the feature's own slice so the
    // compact card button can surface the state via its label.
    outOfStock: "Немає в наявності",
    // PDP buy box, once the position is already in the cart (TASK-409). Mirrors
    // dict.productCard.inCart — the card and the PDP say the same thing, but the
    // card's slice must stay usable on its own.
    inCart: "В кошику",
    inCartAria: (name: string) => `«${name}» вже в кошику — відкрити кошик`,
    // In the cart, but the position sold out meanwhile: the shopper is warned
    // here rather than at checkout, and the button opens the cart to remove it.
    soldOut: "Товар закінчився",
    soldOutAria: (name: string) =>
      `«${name}» у кошику, але закінчився — відкрити кошик`,
  },

  cart: {
    title: "Кошик",
    itemTypes: (n: number) => `Позицій: ${n}`,
    updatedAria: (count: number, subtotal: string) =>
      `Кошик оновлено: товарів ${count}, сума ${subtotal}.`,
    loadError: "Не вдалося завантажити кошик. Спробуйте ще раз.",
    emptyHeading: "Ваш кошик порожній",
    emptySubtitle: "Схоже, ви ще нічого не додали.",
    shopNow: "Перейти до каталогу",
    summaryTitle: "Підсумок замовлення",
    subtotal: "Сума",
    total: "Разом",
    itemsCount: (n: number) => `Товарів: ${n}`,
    checkout: "Оформити замовлення",
    checkoutAria: "Оформити замовлення",
    clear: "Очистити кошик",
    clearing: "Очищення…",
    clearConfirm: "Видалити всі товари з кошика?",
    clearTitle: "Очистити кошик?",
    clearDescription:
      "Усі товари зникнуть із кошика. Скасувати цю дію не можна.",
    clearCancel: "Скасувати",
    clearConfirmAction: "Так, очистити",
    clearError: "Не вдалося очистити кошик. Спробуйте ще раз.",
    secureCheckout: "Безпечне оформлення",
    continueShopping: "Продовжити покупки",
    // Mini-cart slide-out (TASK-167-A).
    openAria: "Відкрити кошик",
    viewCartFull: "Перейти в кошик",
    // line item
    remove: "Видалити",
    removeItemAria: "Видалити товар",
    removeNamedAria: (name: string) => `Видалити «${name}» з кошика`,
    viewProductAria: (name: string) => `Переглянути «${name}»`,
    decreaseAria: "Зменшити кількість",
    increaseAria: "Збільшити кількість",
    quantityAria: "Кількість",
    updateError: "Не вдалося оновити товар. Спробуйте ще раз.",
    // Cart page redesign (Cart.dc.html).
    breadcrumbHome: "Головна",
    breadcrumb: "Кошик",
    countShort: (n: number) => `${n} тов.`,
    inStock: "В наявності",
    outOfStock: "Немає в наявності",
    // A line the API flagged `isActive: false` — the product, or its category,
    // was withdrawn from sale while it sat in the cart (TASK-403). Not a stock
    // problem: no quantity makes it orderable again, so the line offers removal
    // instead of a stepper and holds the checkout CTA until it is gone.
    unavailable: "Недоступно",
    unavailableNote:
      "Товар знято з продажу — приберіть його, щоб оформити замовлення.",
    unavailableRemove: "Прибрати",
    unavailableRemoveAria: (name: string) =>
      `Прибрати недоступний товар «${name}» з кошика`,
    checkoutBlocked:
      "Приберіть недоступні товари з кошика, щоб оформити замовлення.",
    addExtra: "Додати ще товари",
    summaryHeading: "Ваше замовлення",
    itemsLine: "Товари",
    deliveryLine: "Доставка",
    addonServicesLine: "Додаткові послуги",
    payable: "До сплати",
    termsNote: "Натискаючи, ви погоджуєтесь з умовами магазину",
    // Per-item add-on offers — real, server-resolved (TASK-174).
    offersHeading: "Додаткові пропозиції для цього товару",
    // Add-on services (TASK-174) — own namespace so the module's copy stays
    // together as it grows.
    addons: {
      toggleError: "Не вдалося змінити послугу. Спробуйте ще раз.",
      selectedAria: (name: string) => `Послугу «${name}» додано`,
      deselectedAria: (name: string) => `Послугу «${name}» прибрано`,
    },
    // Undo after removing a line (TASK-418). Removal is one click with no
    // confirmation, so the way back is offered right after it — an 8-second
    // toast that re-adds the line with the same add-on services.
    removedToast: (name: string) => `«${name}» прибрано з кошика`,
    undoRemove: "Повернути",
    undoError: "Не вдалося повернути товар. Спробуйте ще раз.",
    // Delivery in the cart (TASK-881). The price depends on the method (Nova
    // Poshta's own tariff, a free pickup point, the courier's flat fee) and on
    // the city — both chosen at checkout, so the cart says when the price
    // appears rather than promising «Безкоштовно» the checkout then contradicts.
    deliveryAtCheckout: "Розрахуємо на наступному кроці",
    sheetDeliveryNote: "Вартість доставки розрахуємо під час оформлення",
    // ── Прибрати недоступні (TASK-657) ──
    // One action under the «приберіть недоступні» reason that clears every
    // withdrawn line at once. N counts LINES, not units: two pieces of one
    // withdrawn case are one thing to remove.
    removeUnavailable: (n: number) =>
      `Прибрати ${n} ${pluralUk(n, "недоступний товар", "недоступні товари", "недоступних товарів")}`,
    removeUnavailableDone: (n: number) =>
      `Прибрано ${n} ${pluralUk(n, "недоступний товар", "недоступні товари", "недоступних товарів")} з кошика`,
    removeUnavailableError: (n: number) =>
      `Не вдалося прибрати ${n} ${pluralUk(n, "недоступний товар", "недоступні товари", "недоступних товарів")}. Спробуйте ще раз.`,
  },

  // Promo code / discount (TASK-079)
  discounts: {
    title: "Промокод",
    placeholder: "Введіть промокод",
    inputAria: "Промокод",
    apply: "Застосувати",
    applying: "Застосування…",
    remove: "Прибрати",
    appliedLabel: (code: string) => `Промокод «${code}» застосовано`,
    discountLine: "Знижка",
    required: "Введіть промокод",
    tooLong: "Промокод занадто довгий",
    // The preview endpoint is behind JwtAuthGuard, so a guest can never apply a
    // code — say so before they spend one on a 401 (TASK-402).
    guestHint: "Промокоди доступні після входу в акаунт.",
    signInCta: "Увійти",
    // Typed error codes from the API map to friendly messages.
    errors: {
      DISCOUNT_NOT_FOUND: "Такого промокоду не існує.",
      DISCOUNT_INACTIVE: "Цей промокод більше не діє.",
      DISCOUNT_NOT_STARTED: "Цей промокод ще не активний.",
      DISCOUNT_EXPIRED: "Термін дії промокоду закінчився.",
      DISCOUNT_MIN_SPEND_NOT_MET:
        "Сума замовлення не досягає мінімуму для цього промокоду.",
      DISCOUNT_MAX_REDEMPTIONS_REACHED:
        "Ліміт використань цього промокоду вичерпано.",
      DISCOUNT_USER_LIMIT_REACHED:
        "Цей промокод уже використано для вашого акаунта або номера телефону.",
      // Status-driven branches (TASK-402). The live demo read a plain 401 as
      // "WELCOME10 не працює" because every failure shared one sentence.
      unauthorized: "Щоб скористатись промокодом, увійдіть в акаунт.",
      forbidden:
        "Сесія застаріла. Оновіть сторінку та застосуйте промокод ще раз.",
      tooManyRequests:
        "Забагато спроб. Зачекайте хвилину і спробуйте промокод ще раз.",
      generic: "Не вдалося застосувати промокод. Спробуйте ще раз.",
    } as Record<string, string>,
    // TASK-2010: a guest previews a code too. It applies only to an order
    // placed with an account — the one checkout creates on the same address.
    requiresAccountNote:
      "Застосується з акаунтом — створимо його під час оформлення.",
  },

  checkout: {
    title: "Оформлення замовлення",
    // Breadcrumbs (TASK-407) — the checkout had no way back to the cart.
    breadcrumbHome: "Головна",
    breadcrumbCart: "Кошик",
    breadcrumb: "Оформлення",
    shippingAddress: "Адреса доставки",
    billingAddress: "Адреса оплати",
    billingSame: "Адреса оплати збігається з адресою доставки",
    orderNotes: "Примітки до замовлення",
    placeOrder: "Підтвердити замовлення",
    placingOrder: "Оформлюємо замовлення…",
    // Multi-step flow navigation (TASK-146).
    nextStep: "Далі",
    prevStep: "Назад",
    reviewHeading: "Перевірте деталі замовлення",
    error400: "Деякі товари можуть бути недоступні. Перегляньте ваш кошик.",
    summaryTitle: "Підсумок замовлення",
    subtotal: "Сума",
    summaryError: "Не вдалося завантажити підсумок кошика.",
    pricesDisclaimer: "Ціни відображають поточний стан вашого кошика.",
    stepShipping: "Доставка",
    stepReview: "Перевірка",
    // TASK-1098: the third step is the outcome screen, not a second confirm —
    // «Підтвердження» sat right after «Підтвердити замовлення» and read as one.
    stepConfirm: "Готово",
    // Progress stepper landmark label (TASK-259-F).
    progressAria: "Прогрес оформлення замовлення",
    deliveryEstimateLabel: "Орієнтовна доставка",
    deliveryEstimateValue: "3–5 робочих днів",
    // Nova Poshta shipping estimate in the order summary (TASK-080).
    shippingCostLabel: "Доставка",
    shippingCalculating: "Розраховуємо…",
    shippingSelectCity: "Оберіть місто для розрахунку",
    // The NP estimate can come back empty or fail outright; the cost row used to
    // fall silent (or, worse, print an ETA where a price belongs) — TASK-402.
    shippingCostUnknown: "Уточнить оператор",
    etaValue: (days: number) => `Орієнтовно ${days}–${days + 1} роб. дн.`,
    fields: {
      firstName: "Ім'я",
      lastName: "Прізвище",
      company: "Компанія",
      address1: "Адреса (рядок 1)",
      address2: "Адреса (рядок 2)",
      city: "Місто",
      state: "Область / регіон",
      postalCode: "Поштовий індекс",
      country: "Країна",
      phone: "Телефон",
      deliveryAddress: "Адреса доставки / №відділення",
    },
    countryPlaceholder: "напр. UA",
    phonePlaceholder: "напр. +380 50 123 4567",
    // TASK-407: the rule is now "380 + 9 digits", so say so BEFORE the shopper
    // trips over it — the error message alone never explains what was wrong.
    phoneHint: "Український номер: +380 і 9 цифр",
    deliveryPlaceholder: "напр. Нова Пошта, відділення №12",
    deliveryHint:
      "Вкажіть місто та відділення Нової Пошти або адресу для кур'єра. Доставку оформлюємо вручну.",
    // Nova Poshta autocomplete (TASK-080).
    cityPlaceholder: "Почніть вводити назву міста",
    warehousePlaceholder: "Оберіть відділення або введіть адресу",
    warehouseHint: "Спершу оберіть місто, щоб побачити відділення Нової Пошти",
    searchLoading: "Пошук…",
    searchEmpty: "Нічого не знайдено",
    // The NP directory is a proxied third party: when the lookup itself fails,
    // "нічого не знайдено" blames the shopper's spelling (TASK-402).
    searchUnavailable:
      "Довідник Нової Пошти тимчасово недоступний — введіть місто вручну.",
    validation: {
      firstName: "Ім'я є обов'язковим",
      lastName: "Прізвище є обов'язковим",
      address1: "Адреса (рядок 1) є обов'язковою",
      city: "Місто є обов'язковим",
      postalCode: "Поштовий індекс є обов'язковим",
      country: "Введіть 2-літерний код країни (напр. UA)",
      phone: "Вкажіть коректний номер телефону",
      deliveryAddress: "Адреса доставки є обов'язковою",
      notesMax: "Примітки не можуть перевищувати 500 символів",
      // TASK-1984: a guest's two names travel as one `contact.name` (max 120).
      fullNameTooLong: "Ім'я та прізвище разом — не більше 120 символів",
      // TASK-1984: street, house and flat travel as one `address1` (max 500).
      courierAddressTooLong:
        "Вулиця, будинок і квартира разом — не більше 500 символів",
      billingRequired:
        "Адреса оплати є обов'язковою, якщо вона відрізняється від адреси доставки.",
    },
    // Checkout redesign (Checkout.dc.html).
    summaryHeading: "Ваше замовлення",
    itemsLine: "Товари",
    countShort: (n: number) => `${n} тов.`,
    discountLine: "Знижка",
    totalLine: "До сплати",
    secureNote: "З'єднання захищене · Ваші дані у безпеці",
    // Payment (TASK-330-B). The choice is real again — but only because every
    // option now has somewhere to go: ON_DELIVERY is the backend's own default,
    // and ONLINE/INSTALLMENTS open a real payment attempt via
    // POST /api/payments/orders/:id/checkout before handing the browser to the
    // provider. The rule this section was rebuilt under: never render an option
    // the storefront cannot carry through. An earlier version offered "Картка
    // онлайн" that reached nothing at all, so a shopper who chose it saw a
    // successful order and believed they had paid.
    paymentHeading: "Оплата",
    payment: {
      onDeliveryTitle: "Оплата при отриманні",
      onDeliveryNote: "Готівкою або карткою у відділенні перевізника.",
      onlineTitle: "Картка онлайн",
      onlineNote: "Захищена оплата карткою на сторінці банку.",
      installmentsTitle: "Оплата частинами",
      // R2 (TASK-2047): never offered at checkout — the operator sets it on a
      // phone order; the shopper only reads it back on their order.
      bankTransferTitle: "Переказ на рахунок",
      installmentsNote:
        "Розстрочка від банку — товар одразу, оплата частинами.",
      // Shown on a disabled option instead of letting a guest dead-end on a 401:
      // the payment endpoint requires an account.
      accountRequired: "Доступно після входу в акаунт.",
      signIn: "Увійти",
      groupAria: "Спосіб оплати",
      redirecting: "Переходимо до оплати…",
      // Handoff failures. None of these ever claim the order is paid.
      errorUnavailable:
        "Онлайн-оплата зараз недоступна. Замовлення прийнято — менеджер зателефонує, щоб узгодити оплату.",
      errorAccount:
        "Щоб оплатити карткою, увійдіть в акаунт. Замовлення вже прийнято.",
      errorConflict: "Це замовлення вже не можна оплатити онлайн.",
      errorGeneric:
        "Не вдалося перейти до оплати. Замовлення прийнято — спробуйте оплатити на сторінці замовлення.",
      // TASK-2010: a guest may pick card / instalments — checkout creates
      // the account on their address in the same step.
      createsAccountNote: "Створимо акаунт на вашу пошту.",
    },
    paymentManagerNote:
      "Менеджер зателефонує, щоб підтвердити замовлення, якщо буде потрібно.",
    // Guest checkout (TASK-338). The contact block appears only for shoppers
    // without an account — a signed-in shopper's account is the source of truth
    // and the backend ignores any contact block they send.
    guest: {
      heading: "Контактні дані",
      emailLabel: "Email",
      emailPlaceholder: "напр. olena@example.com",
      emailHint:
        "Надішлемо підтвердження та посилання на статус замовлення. Реєстрація не потрібна.",
      contactNote:
        "Для звʼязку використаємо імʼя та телефон, які ви вказали в доставці.",
      validationEmail: "Вкажіть коректний email",
      validationEmailRequired: "Email є обовʼязковим",
      // Post-order panel. A guest cannot open /orders/[id]/confirmation — that
      // route needs a JWT — so the success state is rendered in place.
      successHeading: "Замовлення прийнято!",
      successNumberLabel: "Номер замовлення:",
      successEmail: (email: string) =>
        `Підтвердження та посилання на статус замовлення надіслано на ${email}.`,
      successTotal: "До сплати",
      // The account offer comes AFTER the order, never before it.
      accountOfferHeading: "Створити акаунт?",
      accountOfferBody:
        "Збережемо історію замовлень, адреси та обране. Ваші попередні замовлення привʼяжемо до цього email автоматично.",
      accountOfferCta: "Створити акаунт",
      // TASK-2010 (B-12, тема 2) — «Створити акаунт» in the contact block,
      // and the sign-in it turns into when the address already has one.
      createAccountLabel: "Створити акаунт на цю пошту",
      createAccountHint:
        "Акаунт без пароля: замовлення збережуться в кабінеті. Надішлемо лист «Задайте пароль» — він же підтвердить пошту.",
      createAccountForPromo:
        "Промокод діє лише з акаунтом — тож створимо його на цю пошту.",
      createAccountForCard:
        "Оплата карткою чи частинами доступна з акаунтом — тож створимо його на цю пошту.",
      promoRemoved: "Промокод знято: він діє лише з акаунтом.",
      paymentSwitched:
        "Оплату змінено на «Оплата при отриманні»: картка онлайн і оплата частинами доступні лише з акаунтом.",
      accountExistsHeading: "На цю пошту вже є акаунт — увійдіть",
      accountExistsBody:
        "Після входу замовлення збережеться в кабінеті, а заповнене тут не загубиться.",
      accountExistsPerks: "Промокод і оплата карткою — після входу.",
      continueAsGuest:
        "Або продовжуйте як гість — підтвердження прийде на цю пошту.",
      noPasswordPrompt: "Немає пароля?",
      noPasswordCta: "Надішлемо посилання для входу",
      noPasswordSending: "Надсилаємо…",
      noPasswordSent:
        "Якщо на цю пошту є акаунт, ми надіслали посилання. Задайте за ним пароль і поверніться сюди.",
      noPasswordError:
        "Не вдалося надіслати посилання. Спробуйте ще раз за хвилину.",
      // The account was created with the order but signing in failed.
      accountPendingNote:
        "Акаунт створено — перевірте пошту й задайте пароль за посиланням з листа, щоб увійти.",
    },
    // Loyalty bonuses — stub (no loyalty backend — TASK-175).
    bonusesStub: "Списати бонуси (програма лояльності — незабаром)",
    // Review step (TASK-882): the guest email and the chosen payment method are
    // read back before the order is placed; city and branch share one row.
    review: {
      email: "Email",
      delivery: "Доставка",
      payment: "Оплата",
    },
    // Consent on the confirm step (TASK-882, docs/legal-checklist.md §1). The
    // order IS the acceptance of the offer, so the box sits right above
    // «Підтвердити замовлення». The links open a new tab: leaving /checkout
    // would drop the filled form. `and` carries its own spaces, like the
    // registration consent's.
    consent: {
      prefix: "Я приймаю умови",
      offerLink: "публічної оферти",
      and: " та ",
      privacyLink: "політики конфіденційності",
      newTab: "(відкривається в новій вкладці)",
      required:
        "Щоб підтвердити замовлення, прийміть умови публічної оферти та політики конфіденційності.",
    },
    // Delivery method on step 1 (TASK-646, CheckoutDelivery.dc.html). The list
    // comes from GET /api/delivery/methods; the copy is ASCII-apostrophe like the
    // rest of the storefront («Кур'єр»). The courier city is never declined —
    // «Кур'єр · Київ», not «Кур'єр по Києву» (owner decision 2026-10-06).
    delivery: {
      methodHeading: "Спосіб доставки",
      recipientHeading: "Отримувач",
      titles: {
        NOVA_POSHTA: "Нова Пошта",
        PICKUP: "Самовивіз із магазину",
        COURIER: "Кур'єр",
        OTHER: "Інша доставка",
      },
      courierTitle: (city: string) => `Кур'єр · ${city}`,
      // Short names for the review row and the summary's «Доставка · …».
      short: {
        NOVA_POSHTA: "Нова Пошта",
        PICKUP: "Самовивіз",
        COURIER: "Кур'єр",
        OTHER: "Інша доставка",
      },
      // TASK-1998: the method the shopper had chosen is gone — the shop
      // switched it off mid-checkout. One sentence per method, so the
      // adjective agrees with the name («недоступна» / «недоступний»).
      methodUnavailable: {
        NOVA_POSHTA: "Нова Пошта зараз недоступна — оберіть інший спосіб",
        PICKUP: "Самовивіз зараз недоступний — оберіть інший спосіб",
        COURIER: "Кур'єр зараз недоступний — оберіть інший спосіб",
        OTHER: "Інша доставка зараз недоступна — оберіть інший спосіб",
      },
      npTariff: "За тарифом Нової Пошти",
      npQuote: (cost: string, days: number) =>
        `${cost} · ${days}–${days + 1} роб. дн.`,
      free: "Безкоштовно",
      courierTerms: (price: string, freeFrom: string) =>
        `${price} · безкоштовно від ${freeFrom}`,
      operatorQuotes: "Вартість уточнить оператор",
      // Section headings, one per branch.
      npHeading: "Відділення Нової Пошти",
      pickupHeading: "Де забрати",
      courierHeading: "Адреса для кур'єра",
      otherHeading: "Куди доставити",
      npWarehouseLabel: "Відділення або поштомат",
      // NP down (TASK-1097): the city lookup failed, so the shopper types the
      // address by hand and the server treats the order as «інша доставка».
      npDownNotice:
        "Нова Пошта зараз не відповідає, тож список міст недоступний. Введіть місто й адресу вручну — вартість доставки уточнить оператор, коли зателефонує.",
      manualCityPlaceholder: "Введіть назву міста",
      manualAddressLabel: "Адреса доставки",
      manualAddressPlaceholder: "Вулиця, будинок або номер відділення",
      pickupGroupAria: "Пункт самовивозу",
      pickupMapLink: "Як дістатися",
      pickupNote:
        "Повідомимо, коли замовлення буде готове до видачі. Пункт можна змінити до підтвердження.",
      courierCityHint: (city: string) =>
        `Кур'єр доставляє лише в межах міста ${city}. Для інших міст оберіть Нову Пошту.`,
      courierStreet: "Вулиця",
      courierHouse: "Будинок",
      courierApartment: "Квартира",
      courierAddressLine: (street: string, house: string, apartment: string) =>
        [street, house, apartment ? `кв. ${apartment}` : ""]
          .filter(Boolean)
          .join(", "),
      courierRemaining: "До безкоштовної доставки кур'єром ще",
      courierProgressAria: "До безкоштовної доставки",
      courierFree: (threshold: string) =>
        `Доставка кур'єром безкоштовна — сума замовлення від ${threshold}`,
      otherAddressLabel: "Адреса або спосіб доставки",
      otherAddressPlaceholder: "напр. Укрпошта, індекс 88000, вул. Корзо, 5",
      otherAddressHint:
        "Укрпошта, Meest чи інший перевізник — напишіть, як вам зручно.",
      otherNote:
        "Вартість доставки уточнить оператор, коли зателефонує підтвердити замовлення. Оплатити такий спосіб можна лише при отриманні.",
      // «Оплата при отриманні» — where the money changes hands, by method.
      onDeliveryNote: {
        // TASK-2054: the branch collects the order AND NP's delivery tariff.
        NOVA_POSHTA:
          "Готівкою або карткою у відділенні — за замовлення й доставку за тарифом Нової Пошти.",
        PICKUP: "Готівкою або карткою в магазині.",
        COURIER: "Готівкою або карткою кур'єру.",
        OTHER: "Готівкою або карткою при отриманні.",
      },
      // Why a payment method is off for this delivery (the matrix). Beats the
      // sign-in reason: signing in would not unlock it.
      paymentBlockedOther:
        "Недоступно для «Інша доставка»: спершу оператор уточнить вартість доставки.",
      paymentBlockedNpDown:
        "Недоступно, поки вартість доставки не розраховано.",
      paymentBlocked: (method: string) => `Недоступно для «${method}».`,
      // Review step rows.
      reviewMethod: "Доставка",
      reviewWarehouse: "Відділення",
      reviewPickup: "Пункт самовивозу",
      reviewAddress: "Адреса",
      reviewCost: "Вартість доставки",
      reviewManual: "(введено вручну)",
      // Order summary.
      summaryLine: (method: string) => `Доставка · ${method}`,
      summaryWithoutShipping: "Без доставки — її вартість уточнить оператор",
      validation: {
        npCity: "Оберіть місто зі списку Нової Пошти",
        pickupPoint: "Оберіть пункт самовивозу",
        courierStreet: "Вкажіть вулицю",
        courierHouse: "Вкажіть номер будинку",
        otherAddress: "Вкажіть адресу або спосіб доставки",
      },
      // TASK-647: the mobile «До сплати» bar under a total that leaves the
      // delivery out — the short form of `summaryWithoutShipping`.
      payBarWithoutShipping: "без доставки",
      // TASK-2054 (B-13): Nova Poshta is paid at the branch — the estimate row
      // and the note under «До сплати», shared with the order pages.
      npAtBranch: NP_AT_BRANCH,
      // The mobile bar's short form: «До сплати» is the goods, NP comes on top.
      payBarNpAtBranch: "+ доставка у відділенні НП",
    },
    // The title of the refusal alert at the top of step 1; the server's own
    // sentence follows it verbatim (CheckoutDelivery.dc.html #error).
    orderErrorTitle: "Не вдалося оформити замовлення",
    // TASK-2010: the server's account rules, in Ukrainian. ACCOUNT_EXISTS is
    // not an alert — checkout turns the contact block into a sign-in.
    errorDiscountAccountRequired:
      "Промокод діє лише з акаунтом. Ми позначили «Створити акаунт на цю пошту» — підтвердьте замовлення ще раз.",
    errorPaymentAccountRequired:
      "Оплата карткою доступна лише з акаунтом. Ми позначили «Створити акаунт на цю пошту» — підтвердьте замовлення ще раз.",
    // TASK-2521: the cart changed or emptied mid-checkout — most often a second
    // tab or a retry already placed the order, sometimes a line was removed.
    errorCartAlreadyOrdered:
      "Кошик змінився, поки ви оформлювали, — можливо, замовлення вже створено в іншій вкладці. Перевірте «Історія замовлень» або кошик.",
    // TASK-2543: follows the cart's own sentence for a refused promo code
    // (`discounts.errors[code]`) — the way out is the «Прибрати» next to it.
    errorPromoRefusedHint:
      "Приберіть його в «Підсумку замовлення», щоб оформити без знижки.",
  },

  order: {
    thankYou: "Дякуємо за ваше замовлення!",
    orderNumber: "Номер замовлення:",
    placedOn: "Дата замовлення:",
    orderStatusSr: "Статус замовлення",
    paymentStatusSr: "Статус оплати",
    // Direct-access label maps for components that render badge text (TASK-129).
    orderStatusLabels: ORDER_STATUS_LABELS,
    paymentStatusLabels: PAYMENT_STATUS_LABELS,
    orderStatusAria: (status: string, deliveryMethod?: string | null) =>
      `Статус замовлення: ${orderStatusLabelFor(status, deliveryMethod)}`,
    paymentStatusAria: (status: string) =>
      `Статус оплати: ${PAYMENT_STATUS_LABELS[status] ?? status}`,
    // TASK-2048: a cancelled order whose money all went on to its replacement
    // («Залік») got nothing back — «Кошти повернено» would be a false promise.
    paymentLabel: (
      status: string,
      money?: { refundedKop: number; offsetOutKop?: number },
    ) => {
      const offsetKop = money?.offsetOutKop ?? 0;
      const movedToCopy =
        (status === "REFUNDED" || status === "PARTIALLY_REFUNDED") &&
        offsetKop > 0 &&
        (money?.refundedKop ?? 0) <= offsetKop;
      return movedToCopy
        ? "Оплата: перенесена в нове замовлення"
        : `Оплата: ${PAYMENT_STATUS_LABELS[status] ?? status}`;
    },
    itemsOrdered: "Замовлені товари",
    viewProductAria: (name: string) => `Переглянути «${name}»`,
    billingAddress: "Адреса оплати",
    /** Localize a 2-letter country code for display; falls back to the raw code. */
    countryLabel: (code: string) => (code === "UA" ? "Україна" : code),
    totalsTitle: "Підсумок замовлення",
    subtotal: "Сума",
    discount: "Знижка",
    shipping: "Доставка",
    tax: "Податок",
    total: "Разом",
    notesTitle: "Примітки",
    somethingWrong: "Щось пішло не так",
    loadErrorBody: "Не вдалося завантажити ваше замовлення. Спробуйте ще раз.",
    notFoundHeading: "Не вдалося знайти це замовлення",
    notFoundBody: "Замовлення не існує або належить іншому акаунту.",

    // Nova Poshta waybill with copy + track (TASK-217): the order history card
    // and the account order detail render the same `OrderTrackingNumber`.
    tracking: {
      label: "ТТН Нової Пошти",
      copy: "Копіювати",
      copyAria: (ttn: string) => `Копіювати ТТН ${ttn}`,
      copied: "Скопійовано",
      copiedLive: (ttn: string) => `ТТН ${ttn} скопійовано`,
      track: "Відстежити",
      trackAria:
        "Відстежити посилку на сайті Нової Пошти (відкривається в новій вкладці)",
    },

    // ── Online payment (TASK-330-B) ─────────────────────────────────────────
    // The shopper arrives here from the provider's `result_url`. That redirect
    // is unauthenticated and trivially forgeable, and the money is confirmed by
    // a separate server-to-server callback that may land seconds later
    // (docs/payments-liqpay.md §3–§4). So none of this copy asserts payment on
    // its own — it narrates whatever `paymentStatus` the server reports, and
    // says "we are checking" while that is still PENDING.
    payment: {
      heading: "Оплата",
      paidTitle: "Оплату отримано",
      paidBody: "Дякуємо! Ми підтвердили вашу оплату.",
      pendingTitle: "Підтверджуємо вашу оплату",
      pendingBody:
        "Банк ще не надіслав підтвердження. Це може зайняти до кількох хвилин — сторінка оновиться сама.",
      pendingNote:
        "Не хвилюйтесь: якщо гроші списано, замовлення оновиться автоматично.",
      slowTitle: "Оплату ще не підтверджено",
      slowBody:
        "Підтвердження від банку досі не надійшло. Якщо гроші списано, ми оновимо замовлення автоматично — або зателефонує менеджер.",
      failedTitle: "Оплата не пройшла",
      failedBody:
        "Банк відхилив платіж або його було скасовано. Замовлення збережено — можна спробувати оплатити ще раз.",
      refundedTitle: "Кошти повернено",
      refundedBody: "Кошти за це замовлення повернуто на вашу картку.",
      // R2 (TASK-2047 / TASK-2340): a prepaid order — no online payment for the rest.
      partiallyPaidTitle: "Частково оплачено",
      partiallyPaidBody: (paid: string, total: string, rest: string) =>
        `Сплачено ${paid} з ${total}. Залишок ${rest} — при отриманні або переказом, менеджер підкаже.`,
      partiallyPaidBodyNoRest: (paid: string, total: string) =>
        `Сплачено ${paid} з ${total}.`,
      partiallyPaidNoAmount:
        "Частину суми вже сплачено. Решту ви сплачуєте при отриманні або переказом — менеджер підкаже.",
      retry: "Спробувати ще раз",
      retrying: "Переходимо до оплати…",
      // Failures of the retry call itself. Never a claim about the money.
      retryUnavailable:
        "Онлайн-оплата зараз недоступна. Зателефонуйте нам або зачекайте на дзвінок менеджера.",
      retryConflict: "Це замовлення вже не можна оплатити онлайн.",
      retryGeneric: "Не вдалося перейти до оплати. Спробуйте ще раз.",
      // Shown INSTEAD of the retry button once the order itself is closed
      // (TASK-407). Says why there is no button, and says nothing about whether
      // money moved — that stays the job of `paymentStatus` above.
      orderCancelledTitle: "Замовлення скасовано",
      orderCancelledBody:
        "Це замовлення скасовано, тому оплатити його вже не можна. Якщо гроші все ж було списано — зателефонуйте нам, ми повернемо кошти.",
      orderClosedTitle: "Замовлення вже виконано",
      orderClosedBody:
        "Замовлення вже отримано, тож онлайн-оплата для нього недоступна. Якщо є питання щодо оплати — зателефонуйте нам.",
      // TASK-217: an unpaid ONLINE order still holding its reservation, on the
      // account order detail. The title is `orderHistory.awaitingPayment(N)`,
      // the button `orderHistory.pay(total)` — one wording on both screens.
      awaitingBody: (time: string) =>
        `Ми тримаємо товари за вами до ${time}. Якщо оплата не надійде, резерв знімемо, а замовлення скасуємо.`,
      // TASK-2082: one «unpaid order» panel on every order page. The title is
      // the reason — the handoff to the bank broke (checkout sends
      // `?payment=handoff-failed`), the card was refused (`failedTitle`), or
      // just «Очікує оплати · N хв».
      handoffFailedTitle: "Не вдалося перейти до оплати",
      // The coded refusals of the checkout and the switch below once the
      // deadline is gone: the server cancels (or releases) it within a minute,
      // so the sentence does not claim the cancel has already happened.
      deadlinePassed: "Час на оплату минув",
      // TASK-2083: switch an unpaid card order to cash on delivery before the
      // deadline. The line under it is `checkout.delivery.onDeliveryNote`.
      payOnDelivery: "Оплачу при отриманні",
      payOnDeliveryPending: "Змінюємо спосіб оплати…",
      payOnDeliveryDone: "Готово: оплатите при отриманні.",
      payOnDeliveryFailed:
        "Не вдалося змінити спосіб оплати. Спробуйте ще раз.",
    },

    // ── Totals rows (TASK-217) ──────────────────────────────────────────────
    // The confirmation page and the account order detail share one breakdown.
    addons: "Послуги",
    discountWithCode: (code: string) => `Знижка · ${code}`,
    shippingFree: "Безкоштовно",
    // `shippingAddress.shippingCostPending` (delivery OTHER): the 0 booked at
    // checkout is not a price, the operator quotes it later (B-6 §4).
    shippingPending: "Уточнить оператор",
    paymentMethodLabel: "Спосіб оплати",
    // The confirmation page's way into the account copy of the same order.
    viewInAccount: "Деталі замовлення",

    // ── Account order detail `/account/orders/[id]` (TASK-217) ──────────────
    // AccountOrders.dc.html `#detail`. The h1 is
    // `account.dashboard.orderHeading`, the back link `account.dashboard.nav.orders`.
    detail: {
      placedOn: (date: string) => `Оформлено ${date}`,
      stepsAria: "Етапи замовлення",
      // The API keeps no per-stage dates, so only «Оформлено» carries one.
      steps: ["Оформлено", "Підтверджено", "Відправлено", "Отримано покупцем"],
      // A screen reader hears the state the colour shows.
      stepDoneSr: "виконано",
      stepNextSr: "ще попереду",
      closedCancelled: "Замовлення скасовано",
      closedRefunded: "Повернення коштів",
      deliveryHeading: "Доставка",
      deliveryMethod: "Спосіб",
      deliveryRecipient: "Отримувач",
      deliveryCity: "Місто",
      deliveryWarehouse: "Відділення",
      deliveryPickupPoint: "Пункт самовивозу",
      deliveryAddress: "Адреса",
      deliveryTracking: "ТТН",
      trackingNone: "Ще не передано перевізнику",
      // `OrderEntity.deliveryMethod`; the label says how the parcel travels.
      deliveryMethods: {
        NOVA_POSHTA: "Нова Пошта, відділення",
        PICKUP: "Самовивіз із магазину",
        COURIER: "Кур'єр",
        OTHER: "Інша доставка",
      } as Record<string, string>,
      backToList: "До історії замовлень",
      // TASK-2052: a pickup order travels nowhere — its third stage is being
      // ready at the point. Same four stages, same indices as `steps`.
      stepsPickup: [
        "Оформлено",
        "Підтверджено",
        PICKUP_READY_LABEL,
        "Отримано покупцем",
      ],
    },

    // ── Guest order status page (TASK-338) ──────────────────────────────────
    guest: {
      heading: "Ваше замовлення",
      linkInvalidHeading: "Посилання недійсне",
      linkInvalidBody:
        "Посилання на замовлення застаріло або неправильне. Перевірте лист із підтвердженням або зверніться до нас.",
      contactHeading: "Контактні дані",
      // TASK-1999 — the heading on arrival straight from checkout (`?placed=1`);
      // the same words as the in-place panel it replaced.
      placedHeading: "Замовлення прийнято!",
      // The account offer, as a banner at the top (it was a card at the foot
      // of the sidebar). Guest orders move into the account once the email is
      // confirmed (TASK-485), so the banner can promise exactly that.
      registerBannerCta: "Зареєструйтесь — замовлення з'явиться в кабінеті",
      registerBannerBody:
        "Підтвердьте email після реєстрації — і всі замовлення на цю адресу, разом із цим, перейдуть у кабінет автоматично.",
      // TASK-1965 (B-12, тема 1.8): гість подає заяву тим самим діалогом, що й
      // у кабінеті, і бачить рішення тут же. Контакти — ті самі, що у футері.
      returnHeading: "Як повернути товар",
      returnBody: (days: number) =>
        `Товар належної якості можна повернути протягом ${days} днів. Подайте заяву: оберіть позиції й кількість — рішення та його причина зʼявляться на цій сторінці.`,
      returnContacts: "Є питання — зателефонуйте або напишіть нам:",
      // TASK-2010 (д): one click on the same address instead of /register.
      oneClickCta: (email: string) => `Створити акаунт на ${email}`,
      oneClickBody:
        "Без форми й пароля: це замовлення одразу з'явиться в кабінеті, а пароль задасте за посиланням з листа.",
      oneClickPending: "Створюємо акаунт…",
      oneClickCreated: "Акаунт створено — перевірте пошту, щоб задати пароль.",
      oneClickExists: "На цю пошту вже є акаунт — увійдіть.",
      oneClickSignIn: "Увійти",
      oneClickError: "Не вдалося створити акаунт. Спробуйте ще раз.",
      oneClickTooMany: "Забагато спроб. Спробуйте пізніше.",
    },

    // ── «Доставка» after checkout (TASK-647, OrderConfirmation.dc.html) ─────
    // One block for the confirmation page and the guest order page; the
    // account detail reads the same facts. ASCII apostrophe, like the rest of
    // the storefront.
    deliveryBlock: {
      heading: "Доставка",
      methods: {
        NOVA_POSHTA: "Нова Пошта",
        PICKUP: "Самовивіз",
        COURIER: "Кур'єр",
        OTHER: "Інша доставка",
      } as Record<string, string>,
      pickupTitle: (name: string) => `Самовивіз · ${name}`,
      // Owner decision 2026-10-06: the city is not declined — «Кур'єр · Київ».
      courierTitle: (city: string) => `Кур'єр · ${city}`,
      mapLink: "Як дістатися",
      newTab: "(відкривається в новій вкладці)",
      hoursTerm: "Години",
      pickupNote: "Повідомимо, коли замовлення буде готове до видачі.",
      otherNote:
        "Вартість доставки уточнить оператор, коли зателефонує підтвердити замовлення. Її додадуть до суми при отриманні.",
      // Under «Разом» while the delivery is unpriced (shippingCostPending).
      totalWithoutShipping: "Без доставки — її вартість уточнить оператор",
      // TASK-2054 (B-13): a Nova Poshta order booked at 0 — paid at the branch.
      npAtBranch: NP_AT_BRANCH,
    },

    // TASK-2052 (B-12 topic 6): the status of a concrete order — a SHIPPED
    // pickup order is «Готово до видачі». Use this wherever an order is on
    // screen; `orderStatusLabels` stays the generic word.
    pickupReadyLabel: PICKUP_READY_LABEL,
    orderStatusLabelFor,
  },

  // ── Публічна форма «Статус замовлення» (TASK-483) ─────────────────────────
  // Другий спосіб побачити замовлення — той, що не залежить від листа. Тексти
  // навмисно нічого не обіцяють про існування замовлення: сервер на будь-яку
  // невдачу відповідає однаково, тож і сторінка мусить.
  orderLookup: {
    breadcrumbHome: "Головна",
    breadcrumb: "Статус замовлення",
    heading: "Статус замовлення",
    // TASK-1999 — the way in from the guest's success panel and order page.
    entryLink: "Перевірити статус за номером замовлення",
    intro:
      "Введіть номер замовлення з листа-підтвердження та номер телефону, який ви вказали при оформленні.",
    fieldNumber: "Номер замовлення",
    fieldNumberPlaceholder: "10045",
    fieldNumberHint:
      "Номер із листа — можна з «#». Підійде й старий номер із 8 символів.",
    fieldPhone: "Телефон",
    fieldPhonePlaceholder: "+380 XX XXX XXXX",
    submit: "Перевірити",
    submitting: "Шукаємо…",
    searchAgain: "Перевірити інше замовлення",
    errors: {
      numberRequired: "Вкажіть номер замовлення з листа, наприклад 10045",
      phoneRequired: "Вкажіть телефон у форматі +380 XX XXX XXXX",
      // Одне повідомлення на всі невдачі — рівно тому, що сервер їх не
      // розрізняє. Сторінка, яка вгадувала б причину, підказувала б перебирачу.
      notFound:
        "Замовлення з таким номером і телефоном не знайдено. Перевірте номер у листі та телефон, який ви диктували менеджеру.",
      rateLimited:
        "Забагато спроб поспіль. Зачекайте хвилину й спробуйте ще раз.",
      generic: "Не вдалося виконати пошук. Спробуйте ще раз за хвилину.",
    },
    resultsMultiple: (count: number) =>
      `За цим номером і телефоном знайдено замовлень: ${count}`,
    orderNumber: "Номер:",
    placedOn: "Оформлено:",
    itemsHeading: "Товари",
    itemQuantity: (quantity: number) => `× ${quantity}`,
    totalsHeading: "Разом до сплати",
    subtotal: "Сума товарів",
    discount: "Знижка",
    shipping: "Доставка",
    addons: "Послуги",
    total: "Разом",
    deliveryHeading: "Доставка",
    deliveryCity: "Місто",
    deliveryWarehouse: "Відділення",
    deliveryUnknown: "Адресу не вказано",
    trackingHeading: "ТТН",
    trackingNone: "Ще не передано перевізнику",
    // Пояснює, чому тут немає адреси й контактів — щоб це читалось як турбота
    // про покупця, а не як недоробка.
    privacyNote:
      "З міркувань безпеки тут показано лише стан замовлення. Повна адреса доставки та контактні дані доступні за посиланням із листа-підтвердження або в особистому кабінеті.",
    // TASK-626: що чує читач екрана, коли форма змінюється результатом.
    resultsAnnounce: (count: number) =>
      count > 1
        ? `Знайдено замовлень: ${count}. Деталі нижче.`
        : "Замовлення знайдено. Деталі нижче.",
    resultsRegionAria: "Результат перевірки замовлення",
    // TASK-1030: the delivery line by the real method — never the street.
    deliveryNovaPoshta: (warehouse: string | null) =>
      warehouse ? `Нова Пошта: ${warehouse}` : "Нова Пошта",
    deliveryPickup: (point: string) =>
      point ? `Самовивіз: ${point}` : "Самовивіз",
    deliveryCourierMethod: "Кур'єр",
    deliveryOther: "Інший спосіб — вартість уточнить оператор",
    shippingFree: "Безкоштовно",
    shippingPending: "Уточнить оператор",
    // TASK-647 fix: OTHER once the operator has priced it.
    deliveryOtherPriced: "Інший спосіб",
  },

  account: {
    title: "Кабінет",
    profileHeading: "Особисті дані",
    email: "Email",
    firstName: "Ім'я",
    lastName: "Прізвище",
    phone: "Телефон",
    save: "Зберегти зміни",
    saving: "Збереження…",
    saved: "Особисті дані оновлено",
    updateError: "Не вдалося оновити профіль. Спробуйте ще раз.",
    ordersLink: "Історія замовлень",
    ordersLinkDesc: "Переглянути історію замовлень",
    signOut: "Вийти",
    loadError: "Не вдалося завантажити профіль.",
    phoneInvalid: "Вкажіть коректний номер телефону",
    firstNameMax: "Ім'я не може перевищувати 100 символів",
    lastNameMax: "Прізвище не може перевищувати 100 символів",
    // Account dashboard redesign (Account.dc.html).
    dashboard: {
      backHome: "Повернутись на головну",
      greeting: (name: string) => `Привіт, ${name}`,
      logout: "Вихід",
      nav: {
        profile: "Особисті дані",
        orders: "Історія замовлень",
        favorites: "Обране",
        purchases: "Куплені товари",
        history: "Історія переглядів",
        bonuses: "Бонуси",
        compare: "Порівняння",
        settings: "Налаштування",
      },
      navAria: "Розділи кабінету",
      // TASK-217 — the order detail's h1. `ref` is the formatted number,
      // «#10045» — `formatOrderNumber` adds the «#» (TASK-2051).
      orderHeading: (ref: string) => `Замовлення ${ref}`,
      // Profile section
      profileHeading: "Особисті дані",
      contactHeading: "Контактна інформація",
      securityHeading: "Безпека",
      securityNote: "Змінюйте пароль регулярно, щоб захистити свій акаунт.",
      changePassword: "Змінити пароль",
      // --- Приєднані гостьові замовлення (TASK-485) ---------------------------
      // Показується рівно один раз — одразу після підтвердження пошти, бо саме
      // підтвердження і є моментом, коли замовлення переїжджають на акаунт.
      // Мовчки збільшити список означало б, що людина бачить у себе чужі на
      // вигляд замовлення й не розуміє, звідки вони.
      claimedOrdersHeading: "Ми знайшли ваші попередні замовлення",
      // Формулювання «: N» замість «N замовлень» — свідомо: українські числівники
      // вимагають трьох форм, а рядок із числом у кінці правильний для будь-якого
      // N і не потребує окремого помічника відмінювання заради одного банера.
      claimedOrdersBody: (count: number) =>
        `Замовлень, які ви оформлювали без входу в акаунт на цю адресу: ${count}. ` +
        "Тепер вони у вашому профілі.",
      claimedOrdersCta: "Переглянути замовлення",
      claimedOrdersDismiss: "Зрозуміло",
      // Bonuses section (stub — no loyalty backend yet)
      bonusesHeading: "Бонуси",
      bonusesAvailable: "Доступно бонусів",
      bonusesHint: "знижки на наступні покупки",
      bonusesStub:
        "Програма лояльності готується — тут з’являться ваші бали та історія нарахувань.",
      // Settings section (notifications are still a stub; appearance is real)
      settingsHeading: "Налаштування",
      appearanceHeading: "Оформлення",
      // TASK-505 — this line used to promise that the theme "adjusts
      // automatically to your system settings". That stopped being true the
      // moment TASK-412 gave visitors a manual switch, so the note no longer
      // describes the behaviour: it introduces the control right below it.
      appearanceNote:
        "Оберіть тему інтерфейсу. «Системна» відповідає налаштуванням пристрою, а ваш вибір зберігається в цьому браузері.",
      notificationsHeading: "Сповіщення",
      notifs: [
        {
          key: "promo",
          label: "Акції та знижки",
          desc: "Email про розпродажі й персональні пропозиції",
        },
        {
          key: "orders",
          label: "Статус замовлень",
          desc: "Сповіщення про зміну статусу та доставку",
        },
        {
          key: "price",
          label: "Зниження ціни",
          desc: "Коли товар з обраного дешевшає",
        },
      ],
      notifStub: "Налаштування сповіщень поки не зберігаються.",
      // Generic placeholder sections (no backend yet)
      comingSoonTitle: "Розділ у розробці",
      purchasesBody:
        "Куплені товари з’являться тут. Поки що перегляньте свої замовлення.",
      purchasesCta: "До замовлень",
      historyBody:
        "Історія переглядів показується на головній сторінці в блоці «Ви переглядали».",
      historyCta: "На головну",
      compareBody:
        "Порівняння товарів готується. Стежте за оновленнями магазину.",
      compareCta: "До каталогу",
    },
  },

  cancelOrder: {
    trigger: "Скасувати замовлення",
    dialogTitle: "Скасувати замовлення?",
    dialogDescription:
      "Цю дію не можна скасувати. Замовлення закриється, а резерв товарів знімемо.",
    confirm: "Так, скасувати",
    confirming: "Скасовуємо…",
    cancel: "Ні, залишити",
    success: "Замовлення скасовано",
    error: "Не вдалося скасувати замовлення. Спробуйте ще раз.",
  },

  orderHistory: {
    // TASK-217: the same words as the account menu entry
    // (`account.dashboard.nav.orders`) — the list is a section of the account.
    title: "Історія замовлень",
    // The header counter of the SELECTED tab: 1 замовлення, 2–4 замовлення,
    // 5+ / 11–14 замовлень.
    count: (n: number) =>
      `${n} ${pluralUk(n, "замовлення", "замовлення", "замовлень")}`,
    empty: "У вас ще немає замовлень.",
    emptyCta: "Перейти до товарів",
    // A tab other than «Усі» with nothing in it — a line, not the big card.
    tabEmpty: "Тут поки немає замовлень.",
    orderNumber: "Замовлення",
    placedOn: "Дата",
    total: "Разом",
    statusSr: "Статус замовлення",
    view: "Деталі",
    viewAria: (ref: string) => `Деталі замовлення ${ref}`,
    // Units on the card's meta line: Σ quantity, so «2 × кабель» is 2 товари.
    itemCount: (n: number) =>
      `${n} ${pluralUk(n, "товар", "товари", "товарів")}`,
    loadError: "Не вдалося завантажити замовлення. Спробуйте ще раз.",
    backToAccount: "До акаунта",
    tabsAria: "Статус замовлень",
    tabs: {
      all: "Усі",
      active: "Активні",
      delivered: "Отримані",
      cancelled: "Скасовані",
    },
    // An unpaid ONLINE order still holding its reservation (TASK-471).
    awaitingPayment: (minutes: number) => `Очікує оплати · ${minutes} хв`,
    awaitingPaymentNote:
      "Після цього резерв товарів знімемо, а замовлення скасуємо.",
    pay: (total: string) => `Оплатити ${total}`,
  },

  // --- Заява на повернення (TASK-373) ------------------------------------------
  // Закон дає 14 днів на повернення, а в кабінеті не було жодної кнопки: заявку
  // вміла створити лише API, і дістатися до неї покупець не міг.
  returnRequest: {
    trigger: "Подати заяву на повернення",
    triggerAria: (orderNumber: string) =>
      `Подати заяву на повернення за замовленням ${orderNumber}`,
    dialogTitle: "Заява на повернення",
    dialogDescription:
      "Оберіть, що саме повертаєте, і вкажіть причину. Ми звʼяжемося з вами, щойно розглянемо заяву.",
    itemsHeading: "Що повертаєте",
    quantityAria: (productName: string) =>
      `Кількість до повернення: ${productName}`,
    // «1 з 3» — скільки ще можна повернути з того, що куплено. Частину могли
    // повернути раніше: заявок на одне замовлення може бути кілька.
    remainingOf: (remaining: number, ordered: number) =>
      `${remaining} з ${ordered} доступно`,
    nothingLeft: "Уже повернено",
    reason: "Причина повернення",
    reasonPlaceholder: "Наприклад: не підійшов розмір",
    reasonHint: "Необовʼязково, але допоможе нам розглянути заяву швидше.",
    // TASK-1984: `CreateReturnDto.reason` — `@MaxLength(1000)`.
    reasonMax: "Причина — не довше 1000 символів.",
    reasonCounter: (length: number, max: number) => `${length}/${max}`,
    itemsInvalid: "Перевірте вибрані позиції та кількість.",
    // Підказка стоїть поруч із вимкненою кнопкою: вимкнена кнопка без пояснення
    // читається як зламана форма, тож причину завжди видно поруч.
    nothingSelected: "Оберіть хоча б одну позицію.",
    submit: "Надіслати заяву",
    submitting: "Надсилаємо…",
    cancel: "Скасувати",
    success: "Заяву на повернення надіслано.",
    error: "Не вдалося надіслати заяву. Спробуйте ще раз.",
    loadError: "Не вдалося завантажити дані про повернення.",
    // TASK-608: статус останньої заяви на повернення поруч із замовленням в
    // історії. Ключі — сирі значення ReturnStatus з API, фолбек — сам статус.
    statusLabels: {
      REQUESTED: "Заяву подано",
      APPROVED: "Повернення погоджено",
      RECEIVED: "Товар отримано",
      REFUNDED: "Кошти повернено",
      REJECTED: "У поверненні відмовлено",
    } as Record<string, string>,
    // Plain sr-only prefix before the badge label (design-system §2: a <span>
    // without a role is not named by aria-label).
    statusSr: "Статус заяви на повернення",
    // TASK-1962: кілька заяв на одне замовлення підсумовуються, а не
    // показується лише остання — відмова на 1 шт. не ховає погоджену заяву.
    // Погоджено = погоджено або товар уже отримано; завершено = кошти повернено.
    summary: (parts: string) => `Повернення: ${parts}`,
    summaryBuckets: {
      pending: "на розгляді",
      approved: "погоджено",
      completed: "завершено",
      rejected: "відхилено",
    },
    // Історія заяв у деталях замовлення й на сторінці підтвердження.
    historyTitle: "Заяви на повернення",
    historyItem: (ref: string, date: string) => `Заява #${ref} від ${date}`,
    historyItemsAria: "Позиції заяви",
    requestedOutcome: "Чого хотіли",
    // Ключі — сирі значення ReturnOutcome / ReturnDecision з API.
    outcomeLabels: {
      REFUND: "Повернути гроші",
      REPLACEMENT: "Заміна",
      REPAIR: "Ремонт",
    } as Record<string, string>,
    decision: "Рішення",
    decisionLabels: {
      REFUND: "Повернення коштів",
      REPLACEMENT: "Заміна",
      REPAIR: "Ремонт",
      REJECT: "Відмова",
    } as Record<string, string>,
    decidedOn: (date: string) => `від ${date}`,
    decisionReason: "Причина",
    decisionPending: "Заяву розглядаємо — рішення зʼявиться тут.",
    // Старе рішення без причини (до B-12 її не записували). Назву етапу
    // покупцю не показуємо — це внутрішній жаргон; в адмінці лишається «до B-12».
    decisionLegacy: "Причину не вказано",
    repairTitle: "Ремонт",
    repairStepLabels: {
      ACCEPTED: "Прийнято в ремонт",
      SENT_TO_SERVICE: "Передано в сервіс",
      RETURNED_FROM_SERVICE: "Повернуто з сервісу",
      HANDED_TO_CUSTOMER: "Видано вам",
    } as Record<string, string>,
    repairResultLabels: {
      REPAIRED: "відремонтовано",
      UNREPAIRABLE: "не підлягає ремонту",
    } as Record<string, string>,
    // TASK-1964: позиція повністю в живій заяві, яку ще розглядають
    // (на відміну від nothingLeft — товар уже повернувся).
    alreadyClaimed: "Уже заявлено",
    // Без мережі заява не губиться: діалог лишається відкритим і надсилає
    // введене сам, щойно браузер повідомить про зʼєднання.
    offline: "Немає зʼєднання — надішлемо, щойно воно зʼявиться.",
    // TASK-2044: чого хоче покупець — необовʼязково, рішення все одно за
    // магазином. Підписи варіантів — outcomeLabels вище.
    outcomeLegend: "Чого хочу",
    outcomeAny: "На розсуд магазину",
    // Відмови API за кодами RETURN_*; усе інше — error («Спробуйте ще раз»).
    errors: {
      quantityExceeded:
        "Ці позиції вже заявлено в іншій заяві. Ми оновили список — перевірте, що лишилося.",
      itemNotInOrder:
        "Цієї позиції вже немає в замовленні. Ми оновили список — перевірте його.",
      orderNotReturnable:
        "Це замовлення поки не можна повернути — воно ще не доставлене.",
      orderNotFound: "Замовлення не знайдено. Оновіть сторінку.",
    },
  },

  auth: {
    // Support escape hatch on the login form (TASK-287). The API answers every
    // failed login with the same generic message — it never says "your account is
    // deactivated" — so the form always offers a way to reach a human. Shown to
    // everyone; it discloses nothing about any account.
    support: {
      loginTrouble: "Проблеми зі входом?",
      contactLink: "Напишіть у підтримку",
    },
    login: {
      heading: "Увійти",
      email: "Email",
      password: "Пароль",
      submit: "Увійти",
      submitting: "Входимо…",
      noAccount: "Немає акаунта?",
      registerLink: "Реєстрація",
      errorInvalid: "Неправильний email або пароль.",
      // IP throttle on POST /auth/login is 5 per 60 s. Deliberately says only
      // "за хвилину": the separate 15-minute per-account lockout must stay
      // invisible, or the form becomes an account-enumeration oracle (TASK-402).
      errorTooMany: "Забагато спроб. Спробуйте ще раз за хвилину.",
      validationEmail: "Вкажіть коректний email",
      validationPassword: "Пароль є обов'язковим",
      // Slide-out extras (login "as in the mockup"). Social sign-in has no
      // backend yet — stubbed with a toast (TASK-168). Password reset is live
      // (TASK-169): `forgot` links to the reset flow.
      forgot: "Забули пароль?",
      orDivider: "або",
      google: "Google",
      apple: "Apple",
      socialSoon: "Соціальний вхід буде доступний згодом.",
    },
    forgotPassword: {
      heading: "Відновлення пароля",
      description:
        "Введіть email вашого акаунта — ми надішлемо посилання для скидання пароля.",
      email: "Email",
      submit: "Надіслати посилання",
      submitting: "Надсилаємо…",
      success:
        "Якщо такий email зареєстровано, ми надіслали посилання для скидання пароля. Перевірте вашу пошту.",
      backToLogin: "Повернутися до входу",
      validationEmail: "Вкажіть коректний email",
      // TASK-871: the request used to fail silently. Neither line depends on
      // whether the address exists — a 429 is the IP throttle (5 per 60 s) and
      // anything else is the network or the API, so existence-hiding holds.
      errorTooMany: "Забагато спроб. Спробуйте ще раз за хвилину.",
      errorNetwork:
        "Не вдалося надіслати посилання. Перевірте з'єднання з інтернетом і спробуйте ще раз.",
    },
    resetPassword: {
      heading: "Новий пароль",
      description: "Придумайте новий пароль для вашого акаунта.",
      newPassword: "Новий пароль",
      confirmPassword: "Підтвердіть пароль",
      submit: "Зберегти пароль",
      submitting: "Зберігаємо…",
      success: "Пароль оновлено. Тепер увійдіть з новим паролем.",
      errorInvalidToken: "Посилання недійсне або застаріло. Спробуйте ще раз.",
      errorMissingToken:
        "Посилання неповне або пошкоджене. Скористайтеся посиланням з листа ще раз.",
      backToLogin: "Повернутися до входу",
      // TASK-871: a rejected (401) link cannot be retried — offer a fresh one.
      requestNewLink: "Надіслати нове посилання",
    },
    // Change password from /account (TASK-333). Distinct from `resetPassword`,
    // which is the emailed-token flow for someone who cannot sign in at all.
    changePassword: {
      heading: "Зміна пароля",
      currentPassword: "Поточний пароль",
      newPassword: "Новий пароль",
      confirmPassword: "Підтвердіть новий пароль",
      submit: "Зберегти пароль",
      submitting: "Зберігаємо…",
      cancel: "Скасувати",
      // The backend revokes EVERY refresh token, this session included, and
      // clears the refresh cookie. Say so before the user commits: an
      // unannounced sign-out on their phone reads as the site breaking.
      sessionsWarning:
        "Після зміни пароля всі активні сеанси буде завершено — і на інших пристроях, і тут. Вам потрібно буде увійти знову з новим паролем.",
      success: "Пароль змінено. Увійдіть з новим паролем.",
      errorWrongCurrent:
        "Поточний пароль неправильний. Перевірте розкладку та Caps Lock і спробуйте ще раз.",
      validationCurrentRequired: "Введіть поточний пароль",
      validationSameAsCurrent: "Новий пароль має відрізнятися від поточного",
    },
    // Email verification (TASK-342) — the /verify-email landing page and the
    // /account banner.
    verifyEmail: {
      heading: "Підтвердження email",
      checking: "Перевіряємо посилання…",
      successHeading: "Адресу підтверджено",
      successBody: "Дякуємо! Вашу електронну адресу підтверджено.",
      toAccount: "До кабінету",
      errorMissingToken:
        "Посилання неповне або пошкоджене. Скористайтеся посиланням з листа ще раз.",
      errorHeading: "Не вдалося підтвердити адресу",
      // The API answers every confirm failure with ONE generic message on
      // purpose — distinguishing "expired" from "already used" from "the
      // address changed" would let a stranger holding a random token learn
      // facts about an account. So we cannot name the cause; we list the
      // possibilities honestly instead of pretending to know.
      errorBody:
        "Посилання недійсне. Так буває, коли термін дії минув, посиланням уже скористалися або ви змінили пошту після надсилання листа.",
      errorNextStep:
        "Увійдіть у кабінет і надішліть новий лист — він піде на вашу поточну адресу.",
      // /account banner
      bannerUnverifiedTitle: "Адресу не підтверджено",
      bannerUnverifiedBody:
        "Підтвердіть пошту — тоді ваші відгуки враховуватимуться в рейтингу, а замовлення без входу з'являться в кабінеті.",
      bannerVerified: "Адресу підтверджено",
      resend: "Надіслати лист повторно",
      resending: "Надсилаємо…",
      resendSuccess:
        "Якщо адресу ще не підтверджено, ми надіслали лист. Перевірте пошту, зокрема теку «Спам».",
      resendError: "Не вдалося надіслати лист. Спробуйте ще раз за хвилину.",
    },
    // TASK-396 — changing the address you sign in with. The address changes only
    // after the link in the NEW inbox is clicked; the OLD inbox gets a warning
    // with a way back. Every line here has to keep saying that, because the
    // natural assumption — "I pressed save, so it changed" — is wrong on purpose.
    changeEmail: {
      open: "Змінити email",
      heading: "Зміна адреси для входу",
      intro:
        "Ми надішлемо посилання на нову адресу. Адреса для входу зміниться лише після того, як ви його відкриєте. На поточну адресу прийде лист із можливістю скасувати зміну.",
      newEmail: "Нова адреса",
      currentPassword: "Поточний пароль",
      submit: "Надіслати посилання",
      submitting: "Надсилаємо…",
      cancel: "Скасувати",
      sentHeading: "Перевірте нову пошту",
      sentBody: (email: string) =>
        `Ми надіслали посилання на ${email}. Поки ви його не відкриєте, входьте з поточною адресою. Термін дії посилання вказано в листі.`,
      sessionsWarning:
        "Після підтвердження всі сеанси буде завершено — увійдіть знову з новою адресою.",
      validationEmail: "Вкажіть коректний email",
      validationSame: "Це вже ваша поточна адреса",
      validationPassword: "Введіть поточний пароль",
      errorWrongPassword:
        "Поточний пароль неправильний. Перевірте розкладку та Caps Lock і спробуйте ще раз.",
      errorTaken: "Ця адреса вже зареєстрована в іншому акаунті.",
      errorTooMany: "Забагато спроб. Спробуйте ще раз за хвилину.",
    },
    // /confirm-email-change — the link from the NEW inbox.
    confirmEmailChange: {
      heading: "Нова адреса для входу",
      checking: "Застосовуємо зміну…",
      successHeading: "Адресу змінено",
      successBody:
        "Тепер ви входите з новою адресою. Ми завершили всі сеанси — увійдіть знову.",
      toLogin: "Увійти",
      errorMissingToken:
        "Посилання неповне або пошкоджене. Скористайтеся посиланням з листа ще раз.",
      errorHeading: "Не вдалося змінити адресу",
      // One generic 400 from the API for every cause, like verify-email.
      errorBody:
        "Посилання недійсне. Так буває, коли термін дії минув, посиланням уже скористалися, зміну скасували з попередньої адреси або ви надіслали новіший запит.",
      errorTaken:
        "Поки лист чекав, цю адресу зареєстрував інший акаунт. Адресу для входу не змінено — оберіть іншу.",
      errorNextStep:
        "Увійдіть із поточною адресою й надішліть новий запит у кабінеті.",
    },
    // /revert-email-change — the "this wasn't me" link from the OLD inbox.
    revertEmailChange: {
      heading: "Скасування зміни адреси",
      checking: "Скасовуємо зміну…",
      successHeading: "Зміну скасовано",
      successBody:
        "Адреса для входу — знову ця, з якої ви відкрили лист. Ми завершили всі сеанси на всіх пристроях. Радимо одразу змінити пароль.",
      toLogin: "Увійти",
      toForgotPassword: "Змінити пароль",
      errorMissingToken:
        "Посилання неповне або пошкоджене. Скористайтеся посиланням з листа ще раз.",
      errorHeading: "Не вдалося скасувати зміну",
      errorBody:
        "Посилання недійсне: термін дії минув або ним уже скористалися.",
      errorTaken:
        "Попередню адресу вже зайняв інший акаунт, тому повернути її автоматично не вдалося.",
      errorNextStep:
        "Напишіть нам — ми допоможемо повернути доступ до акаунта.",
      toContact: "Звернутися до підтримки",
    },
    register: {
      heading: "Створити акаунт",
      email: "Email",
      firstName: "Ім'я",
      lastName: "Прізвище",
      password: "Пароль",
      confirmPassword: "Підтвердіть пароль",
      submit: "Створити акаунт",
      submitting: "Створюємо…",
      haveAccount: "Вже є акаунт?",
      signInLink: "Увійти",
      errorConflict: "Цей email вже зареєстровано.",
      validationEmail: "Вкажіть коректний email",
      validationFirstName: "Ім'я є обов'язковим",
      validationLastName: "Прізвище є обов'язковим",
      validationPassword: "Пароль має містити щонайменше 8 символів",
      // Shopper policy (owner decision 2026-09-10 / TASK-407): a LOWERCASE
      // letter and a digit, no uppercase requirement. Says «малу» because the
      // regex means it — «PAROLE123» is refused, and a message describing a
      // laxer rule than the one enforced reads as a broken form. The strict
      // variant below is what staff accounts still answer to.
      validationPasswordPolicy: "Пароль має містити малу літеру та цифру",
      validationPasswordPolicyStaff:
        "Пароль службового акаунта має містити велику та малу літери й цифру",
      // Shown under the password field, before anything goes wrong.
      passwordHint: "Щонайменше 8 символів, з малою літерою та цифрою",
      validationPasswordMatch: "Паролі не збігаються",
      terms: "Погоджуюсь з умовами використання та політикою конфіденційності",
      validationTerms: "Потрібно прийняти умови використання",
      // TASK-749: підпис поля-пастки для ботів (людина його не бачить).
      honeypotLabel: "Не заповнюйте це поле",
      // TASK-871: the consent names AND links the documents. `consentPrefix`
      // labels the checkbox; the two links describe it. `terms` above is the
      // old unlinked sentence (append-only block — left in place, unused).
      consentPrefix: "Погоджуюсь з",
      consentOfferLink: "умовами публічної оферти",
      consentAnd: " та ",
      consentPrivacyLink: "політикою конфіденційності",
      consentNewTab: "(відкривається в новій вкладці)",
    },
    logout: {
      signOut: "Вийти",
      signingOut: "Виходимо…",
    },
    // Header account slide-out (TASK-167-A).
    sheet: {
      title: "Кабінет",
      tabLogin: "Вхід",
      tabRegister: "Реєстрація",
    },
    // Google OAuth sign-in (TASK-168). Apple stays a stub (owner decision
    // 2026-07-11) — no new keys for it; `socialSoon` (already defined above,
    // under `login`) is untouched and still used verbatim for the Apple button.
    oauth: {
      error:
        "Не вдалося увійти через Google. Спробуйте ще раз або скористайтеся email і паролем.",
    },
    // TASK-2010 — /account-setup, the «Задайте пароль» letter from checkout.
    // Both buttons prove the address; only one of them sets a password.
    accountSetup: {
      heading: "Задайте пароль",
      intro:
        "Посилання підтверджує вашу пошту. Задайте пароль, щоб входити з будь-якого пристрою, або пропустіть — увійдемо зараз, а пароль задасте пізніше через «Забули пароль?».",
      password: "Пароль",
      confirmPassword: "Підтвердіть пароль",
      submit: "Зберегти пароль",
      submitting: "Зберігаємо…",
      skip: "Пропустити",
      errorMissingToken:
        "Посилання неповне або пошкоджене. Скористайтеся посиланням з листа ще раз.",
      errorInvalid:
        "Посилання недійсне: термін дії минув або ним уже скористалися.",
      errorNextStep:
        "Задайте пароль через відновлення — посилання прийде на вашу пошту.",
      toForgotPassword: "Відновити пароль",
      errorTooMany: "Забагато спроб. Спробуйте ще раз за хвилину.",
    },
    // TASK-2010: /verify-email for an account WITH a password — only its owner,
    // signed in, may confirm it. The link is not spent by the refusal.
    verifySignIn: {
      heading: "Увійдіть, щоб підтвердити пошту",
      body: "Ця адреса належить акаунту з паролем. Увійдіть у нього — і ми одразу підтвердимо пошту. Посилання досі дійсне.",
      forgot: "Не пам'ятаєте пароль?",
      forgotLink: "Відновити пароль",
    },
  },

  meta: {
    // TASK-1639 — `title.default` and the manifest description: built from the
    // admin-managed store name, so a rename in /settings/seo reaches them too.
    rootTitle: (siteName: string) =>
      `${siteName} — магазин аксесуарів для телефонів`,
    rootDescription:
      "Ваш магазин аксесуарів для мобільних телефонів — чохли, зарядні пристрої, захисні скельця та інше.",
    homeTitle: "Головна",
    homeDescription:
      "Відкрийте для себе преміальні аксесуари для телефонів — чохли, зарядні пристрої, захисні скельця та інше.",
    productsTitle: "Товари",
    productsDescription:
      "Перегляньте всі аксесуари для телефонів — фільтруйте за категорією, ціною та ключовим словом і сортуйте, щоб знайти саме те, що потрібно.",
    categoriesTitle: "Категорії",
    categoriesDescription:
      "Усі категорії товарів магазину — оберіть розділ і перейдіть до потрібних товарів.",
    // Compatibility landing pages (TASK-490). The <title>/description twin of
    // `catalog.compatHeading`/`compatSubtitle`: same pair, phrased for a SERP
    // snippet rather than for the top of the page. Both are overridden field by
    // field by the device model's admin `metaTitle`/`metaDescription`.
    compatTitle: (categoryName: string, deviceName: string) =>
      `${categoryName} для ${deviceName}`,
    compatDescription: (
      categoryName: string,
      deviceName: string,
      siteName: string,
    ) =>
      `${categoryName} для ${deviceName} у ${siteName} — перевірена сумісність, оригінальні аксесуари та швидка доставка по Україні.`,
    // Shown only for the split second before notFound() owns the response: a
    // 404 still needs *a* metadata object (same shape as the category landing).
    compatFallbackTitle: "Сумісні аксесуари",
    productFallbackTitle: "Товар",
    productFallbackDescription: "Переглянути деталі товару.",
    pageFallbackTitle: "Сторінка",
    // The page titles below are bare page names: the root layout's title
    // template appends the store name to every child segment's string title,
    // static or from generateMetadata (TASK-1628 — they used to read
    // «Кошик | <назва> | <назва>»).
    cartTitle: "Кошик",
    cartDescription: "Перегляньте та змініть товари у вашому кошику.",
    checkoutTitle: "Оформлення замовлення",
    checkoutDescription: "Завершіть оформлення покупки.",
    orderTitle: (ref: string) => `Замовлення ${ref} прийнято`,
    // TASK-2051: what the server renders before the order (and its number) has
    // loaded — the client swaps it for `orderTitle("#10045")`.
    orderTitlePending: "Замовлення прийнято",
    // Deliberately carries no order reference: the URL that reaches this page is
    // a bearer token from an email, so the title must stay uninformative to
    // anyone the link is forwarded to (TASK-338).
    guestOrderTitle: "Статус замовлення",
    // TASK-483: публічна форма «номер + телефон». Індексувати її МОЖНА — на
    // відміну від сторінки за токеном, тут в URL немає нічого приватного, а
    // покупець, який шукає «як дізнатися статус замовлення», має її знайти.
    orderLookupTitle: "Статус замовлення за номером",
    orderLookupDescription:
      "Перевірте стан замовлення за номером із листа-підтвердження та номером телефону — без реєстрації та входу.",
    loginTitle: "Вхід",
    loginDescription: "Увійдіть до свого акаунта.",
    registerTitle: "Реєстрація",
    registerDescription: "Створіть новий акаунт.",
    forgotPasswordTitle: "Відновлення пароля",
    forgotPasswordDescription: "Отримайте посилання для скидання пароля.",
    resetPasswordTitle: "Новий пароль",
    resetPasswordDescription: "Установіть новий пароль для вашого акаунта.",
    verifyEmailTitle: "Підтвердження email",
    verifyEmailDescription: "Підтвердіть свою електронну адресу.",
    // TASK-396 — the two landing pages of an address change.
    confirmEmailChangeTitle: "Нова адреса для входу",
    confirmEmailChangeDescription: "Підтвердіть нову адресу для входу.",
    revertEmailChangeTitle: "Скасування зміни адреси",
    revertEmailChangeDescription: "Скасуйте зміну адреси для входу.",
    accountTitle: "Кабінет",
    accountDescription: "Керуйте профілем та переглядайте свої замовлення.",
    ordersDescription: "Історія ваших замовлень.",
    // TASK-217 — the order history as a section of the account.
    accountOrdersTitle: "Історія замовлень",
    accountOrderTitle: (ref: string) => `Замовлення ${ref}`,
    // TASK-2051: the same, for the order page inside the account.
    accountOrderTitlePending: "Замовлення",
    blogTitle: "Блог",
    // TASK-1639 — the blog / contact hub fallbacks name the admin-managed
    // store; `buildHubMetadata` passes the name it resolves.
    blogDescription: (siteName: string) =>
      `Огляди, гайди та поради про смартфони, аксесуари й техніку — від команди ${siteName}.`,
    notFoundTitle: "Сторінку не знайдено",
    notFoundDescription:
      "Схоже, такої сторінки не існує. Скористайтеся пошуком або поверніться на головну.",
    promoTitle: "Акції та знижки",
    promoDescription:
      "Найкращі ціни сезону — промокоди тижня та товари зі знижкою на аксесуари для телефонів.",
    contactTitle: "Звʼязатися з нами",
    contactDescription: (siteName: string) =>
      `Гаряча лінія, пошта, месенджери та адреса шоуруму — оберіть зручний спосіб звʼязку з ${siteName}.`,
    // TASK-546 — `og:image:alt` of the committed brand card and the alt floor
    // of `buildOgImages`: the resolved store name, not a literal.
    brandCardAlt: (siteName: string) =>
      `${siteName} — магазин аксесуарів для телефонів`,
    // TASK-2010 — /account-setup.
    accountSetupTitle: "Задайте пароль",
    accountSetupDescription: "Завершіть створення акаунта.",
  },

  // TASK-077 — variant dots + quick-add overlay on the product card.
  productCard: {
    /** Accessible label for the swatch row, listing the available colours. */
    colorsAvailable: (names: string[]) =>
      `Доступні кольори: ${names.join(", ")}`,
    /** Overflow indicator when more colours exist than dots shown. */
    moreColors: (n: number) => `+${n}`,
    /** Aria label for the hover/focus quick-add button. */
    quickAddAria: (name: string) => `Швидко додати «${name}» до кошика`,
    /** Compact label shown inside the quick-add overlay button. */
    quickAdd: "Швидке додавання",
    /** Aria label for the card "Купити" button. */
    buyAria: (name: string) => `Купити «${name}»`,
    /** Label for the card action once the product is already in the cart (TASK-213). */
    inCart: "В кошику",
    /** Aria label for the in-cart card action — clicking opens the mini-cart. */
    inCartAria: (name: string) => `«${name}» вже в кошику — відкрити кошик`,
    /**
     * Availability line above the card action row. Stock only — the card makes
     * no delivery-time promise (owner decision 2026-10-30, TASK-2080).
     */
    inStockLine: "В наявності",
    outOfStockLine: "Немає в наявності",
    /** Advertised "from {price}" prefix when a group has cheaper variants. */
    priceFrom: "від",
    /** Aria label for the wishlist heart when the product is NOT saved. */
    wishlistAddAria: (name: string) => `Додати «${name}» в обране`,
    /** Aria label for the wishlist heart when the product IS saved. */
    wishlistRemoveAria: (name: string) => `Прибрати «${name}» з обраного`,
  },

  // TASK-076 — wishlist / favorites (guest via cookie, merges on login).
  wishlist: {
    /** Header icon accessible label — the same word as its visible caption
     *  `header.wishlistLabel`, so the spoken name contains the shown one. */
    headerAria: "Обране",
    /** Mobile-menu link + nav label. */
    navLabel: "Обране",
    /** Page heading and breadcrumb leaf — «Обране» everywhere (owner 7.11,
     *  TASK-875), the same word as the header caption and the footer link. */
    heading: "Обране",
    /** Empty-state heading + body + CTA (Д3-2: the CTA leads to the active
     *  device's hub when one is saved — `emptyDeviceCta` — else here). */
    emptyHeading: "В обраному поки порожньо",
    emptyBody: "Натисніть ♡ на картці товару — він з’явиться тут.",
    emptyCta: "До каталогу",
    emptyDeviceCta: (device: string) => `Усе для ${device}`,
    /** Remove-from-list control on a saved card. */
    removeAria: (name: string) => `Прибрати «${name}» з обраного`,
    remove: "Прибрати",
    /** Error toast when a toggle/remove mutation fails. */
    error: "Не вдалося оновити обране. Спробуйте ще раз.",
    /** Metadata for the /wishlist route. The bare page name: the root
     *  layout's title template appends the store name (TASK-875 — it used to
     *  read «Список бажань | <назва> | <назва>»). */
    metaTitle: "Обране",
    metaDescription: "Товари, які ви зберегли в обране.",
    // TASK-167-P — wishlist redesign (Wishlist.dc.html): a client-side toolbar
    // (view / sort / add-all) + sidebar filters over the fetched saved items.
    breadcrumbHome: "Головна",
    sortAria: "Сортувати обране",
    // Menu labels (Д3-2 Wishlist §5); the trigger shows `sortValue` after
    // its «Спочатку:» prefix.
    sort: {
      recent: "Спочатку нещодавно додані",
      priceAsc: "Спочатку дешевші",
      priceDesc: "Спочатку дорожчі",
      sale: "Спочатку зі знижкою",
    },
    sortValue: {
      recent: "нещодавно додані",
      priceAsc: "дешевші",
      priceDesc: "дорожчі",
      sale: "зі знижкою",
    },
    quickTitle: "Обирайте швидко",
    quickSale: "Зі знижкою",
    quickInStock: "В наявності",
    addAll: "Додати все в кошик",
    addAllDone: "Товари з обраного додано в кошик",
    addAllNone: "Немає доступних товарів для додавання",
    noMatchHeading: "За цими фільтрами нічого немає",
    noMatchBody: (total: number) =>
      `В обраному ${total} ${pluralUk(total, "товар", "товари", "товарів")} — приберіть частину фільтрів.`,
    priceChip: (min: string, max: string) => `${min || "0"} – ${max || "∞"} ₴`,
    // TASK-1300 — /wishlist as «каталог №2»: category rail section, the fold
    // past five rows, the count line while filters narrow the list, and the
    // chip labels (already-formatted money in, so the caller owns the locale).
    categoryTitle: "Категорія",
    showAllFacets: (n: number) => `Показати всі (${n})`,
    showFewerFacets: "Згорнути",
    foundOf: (found: number, total: number) => `Знайдено: ${found} з ${total}`,
    categoryChip: (name: string) => `Категорія: ${name}`,
    priceRangeChip: (min: string, max: string) => `Ціна: ${min} — ${max}`,
    // TASK-1300 · Д3-2 (Wishlist.dc.html): the catalogue's cards and filters,
    // the device switch (off by default), the per-card fit mark for every
    // saved device, and removal with an undo toast instead of a confirm.
    /** Spoken form of the count beside the h1 («Обране 9»). */
    headCountAria: (n: number) =>
      `${n} ${pluralUk(n, "товар", "товари", "товарів")}`,
    subWithDevice:
      "Позначка на картці скаже, до якого з ваших пристроїв товар підходить",
    subGuest: "Збережене на цьому пристрої; увійдіть, щоб бачити його скрізь",
    /** Toolbar count while filters narrow the list: «7 з 9». */
    shownOf: (shown: number, total: number) => `${shown} з ${total}`,
    addAllCount: (n: number) => `Додати все в кошик · ${n}`,
    addAllInCart: "Усе в кошику",
    addAllInCartAria: "Усе з обраного вже в кошику — відкрити кошик",
    devices: {
      subNoDevice: "Оберіть пристрій — покажемо, що до нього підходить",
      subOne: (device: string) => `Лише сумісне з ${device}`,
      subMany: (n: number) =>
        `Лише те, що підходить хоча б до одного з ${n} ваших`,
      subOff: "Вимкнено — показуємо все; в обраному це типово",
      chipMany: (n: number) => `Для моїх пристроїв · ${n}`,
    },
    /** Fit mark with several saved devices (one device: `dict.deviceFit`). */
    fitsDevices: (devices: string) => `Підходить: ${devices}`,
    fitsNone: "Не для ваших пристроїв",
    removedToast: (name: string) => `Прибрали «${name}»`,
    undoRemove: "Повернути",
    undoError: "Не вдалося повернути товар в обране. Спробуйте ще раз.",
  },

  // TASK-188 — reusable newsletter subscribe form (features/newsletter-subscribe).
  // Shared across the homepage newsletter block and the promo newsletter block.
  newsletterForm: {
    emailLabel: "Email для підписки",
    placeholder: "Ваш email",
    submit: "Підписатися",
    pending: "Підписуємо…",
    /**
     * Success message. Thanks only: subscribing issues no promo code
     * (TASK-2698), so the message must not promise one.
     */
    success: "Дякуємо за підписку!",
    /** Inline validation message for an empty/invalid email (mirrors zod). */
    invalidEmail: "Вкажіть коректний email",
    /** Generic failure. */
    error: "Не вдалося підписатися. Спробуйте ще раз.",
    /** 429 — too many attempts. */
    rateLimited: "Забагато спроб. Зачекайте хвилину та спробуйте знову.",
  },

  // TASK-086 — product quick-view modal (widgets/product-quick-view).
  quickView: {
    trigger: (name: string) => `Швидкий перегляд «${name}»`,
    title: "Швидкий перегляд",
    dialogDescription: (name: string) =>
      `Швидкий перегляд товару «${name}»: ціна, наявність і швидке додавання в кошик.`,
    loadError: "Не вдалося завантажити товар. Спробуйте ще раз.",
    retry: "Спробувати ще раз",
    viewFullDetails: "Переглянути повну сторінку товару",
    variantsNote: "Кольори та інші варіанти доступні на сторінці товару.",
  },

  // TASK-532 — the light / system / dark switch (`features/theme`). It renders
  // in three hosts — the header row, the slide-out menu and the account card
  // «Оформлення» — so its copy lives here under its own name rather than in
  // `header` or `account`: editing a "header" string must not silently change
  // the account page, and vice versa.
  theme: {
    /** The radiogroup's accessible name (a visible caption in the menu).
     *  "Оформлення" alone would read as "checkout" next to a cart icon. */
    groupAria: "Тема оформлення",
    light: "Світла",
    system: "Системна",
    dark: "Темна",
    /** Header theme button (TASK-2073): names what a click WILL do, from the
     *  effective theme — a light page offers dark and vice versa. */
    enableDark: "Увімкнути темну тему",
    enableLight: "Увімкнути світлу тему",
    /** The slide-out menu's row with the dark-theme switch (TASK-2073). */
    darkRow: "Темна тема",
  },

  // --- Admin-managed recommendation carousels (TASK-139) ---------------------
  // Deliberately minimal: each carousel's heading is admin-authored data, an
  // empty carousel renders nothing, and fetch errors resolve to the same
  // "render nothing" via the resilient carousels-server helper — so only the
  // two static scroll-arrow labels need dictionary strings.
  carousels: {
    /** aria-label for the scroll-left arrow. */
    prevAria: "Попередні товари",
    /** aria-label for the scroll-right arrow. */
    nextAria: "Наступні товари",
  },

  // --- Telegram order notifications (TASK-679) ------------------------------
  // One connect flow, two hosts: the account «Налаштування → Сповіщення» card
  // and the guest checkout success panel. The flow's own copy is at the top;
  // each host's framing sits in its own sub-block. Telegram is always IN
  // ADDITION to the e-mail — every state says so, because the order
  // confirmation goes by e-mail whatever happens here (plan 187).
  telegramNotifications: {
    connectAccount: "Підключити",
    connectGuest: "Підключити Telegram",
    /** «Відкрийте бота <b>@bot</b> і натисніть…» — the bot name is bold between the two halves. */
    waitingBefore: "Відкрийте бота",
    waitingAfter:
      "і натисніть «Старт». На комп'ютері — відскануйте код телефоном.",
    openTelegram: "Відкрити Telegram",
    opensInNewTab: "(відкриється в новій вкладці)",
    pressedStart: "Я натиснув «Старт»",
    cancel: "Скасувати",
    oneTimeHint: "Посилання одноразове й діє обмежений час.",
    pollFailing:
      "Не вдається перевірити, чи Telegram підключився, — пробуємо ще раз. Якщо «Старт» уже натиснуто, зачекайте хвилину.",
    linkLoading: "Готуємо посилання…",
    qrLabel: "QR-код: посилання на бота магазину в Telegram",
    /** 409 — the bot is not answering right now. */
    linkConflict:
      "Telegram зараз недоступний. Листи на пошту приходять як завжди.",
    linkError: "Не вдалося отримати посилання. Спробуйте ще раз.",
    account: {
      blockTitle: "Куди надсилати сповіщення про замовлення",
      blockSub: "Підтвердження та відправлення замовлення.",
      mailTitle: "Пошта",
      mailSub: (email: string) =>
        `${email} — підтвердження замовлення приходить сюди завжди`,
      mailAlways: "Завжди",
      telegramTitle: "Telegram",
      off: "Додатково до пошти — підтвердження й відправлення замовлення в чат.",
      waiting: "Чекаємо, поки ви натиснете «Старт» у боті…",
      on: (label: string) =>
        `Підключено як ${label}. Пошта теж приходить, як і раніше.`,
      onNoLabel: "Підключено. Пошта теж приходить, як і раніше.",
      na: "Тимчасово недоступно. Листи на пошту приходять як завжди.",
      /** The status read failed — say it, never pretend «off». */
      statusError:
        "Не вдалося перевірити Telegram. Листи на пошту приходять як завжди.",
      checking: "Перевіряємо Telegram…",
      connectedPill: "Підключено",
      disconnect: "Відключити",
      disconnectError: "Не вдалося відключити Telegram. Спробуйте ще раз.",
      /** Sub-heading over the (still local-only) topic toggles. */
      topicsHeading: "Про що повідомляти",
    },
    guest: {
      heading: "Стежте за замовленням у Telegram",
      body: (orderNumber: string) =>
        `Напишемо в Telegram підсумок замовлення ${orderNumber} і коли його відправлять. Лист на пошту все одно прийде.`,
      connected: (email: string) =>
        `Підключено. Повідомлення про це замовлення прийдуть у Telegram і на ${email}.`,
    },
  },
  /** Signed storefront preview of drafts (TASK-669, plan 186). */
  preview: {
    /** Accessible name of the bottom bar region. */
    barLabel: "Режим прев'ю",
    title: "Це прев'ю",
    /** Shown from `sm` up: what the visitor is looking at. */
    homeHint: "Так головну побачать покупці після публікації",
    pageHint: "Так сторінку побачать покупці після публікації",
    expires: (when: string) => `посилання діє до ${when}`,
    exit: "Вийти з прев'ю",
    /** The landing after a link the API refused (invalid, expired, revoked). */
    invalid:
      "Посилання на прев'ю недійсне або вже не діє. Показуємо сторінку такою, якою її бачать покупці зараз.",
  },
  // SД3 sections live in ./dict-sections/* — one module per cluster.
  devicePicker: devicePickerDict,
  deviceFit: deviceFitDict,
  devicePages: devicePagesDict,
  searchDevice: searchDeviceDict,
  catalogMenu: catalogMenuDict,
  sheets: sheetsDict,
} as const;

export type Dictionary = typeof dict;
