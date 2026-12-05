import { countLabel, pluralUk } from "../lib/plural";

/**
 * The three Ukrainian forms of «особа», for the one string that needs them
 * (TASK-480).
 *
 * THE FILE'S GENERAL RULE IS THE OPPOSITE — see `users.notesCharsLeft`: a
 * count-free colon form («Вибрано: 3») is grammatical for every value and costs
 * no table, and hand-rolled plural tables are what `shared/lib/format/
 * formatDate.ts` refuses to have. This is the exception, and it is a product
 * decision rather than a style one: «Повний доступ мають N осіб» is the sentence
 * plan 181 decision 5 asks for by name — the count of people with full access is
 * not capped, it is put in front of the owner in words they will read. Rendering
 * it as «мають 2 осіб» on the screen whose whole job is to be noticed is not a
 * trade worth making, and the colon form («Людей із повним доступом: 2») loses
 * the phrasing the decision was written in.
 *
 * Ukrainian rule: 1 → особа, 2–4 → особи, everything else → осіб, with 11–14
 * taking the last form despite ending in 1–4.
 */
function personForm(count: number): string {
  const abs = Math.abs(count) % 100;
  if (abs >= 11 && abs <= 14) return "осіб";
  switch (abs % 10) {
    case 1:
      return "особа";
    case 2:
    case 3:
    case 4:
      return "особи";
    default:
      return "осіб";
  }
}

/**
 * Ukrainian UI dictionary for the admin panel (store-admin). Mirrors the
 * store-client dictionary pattern: a single typed `dict` const so every label is
 * defined in one place. Grow this per area as screens are localized.
 */
export const dict = {
  brand: "CaseStore",

  app: {
    metaTitle: "Адмін-панель — Магазин мобільних аксесуарів",
    metaDescription:
      "Адмін-панель для керування товарами, замовленнями та користувачами.",
  },

  nav: {
    dashboard: "Панель",
    products: "Товари",
    productGroups: "Групи товарів",
    catalogImport: "Імпорт каталогу",
    categories: "Категорії",
    brands: "Бренди",
    addonServices: "Додаткові послуги",
    devices: "Пристрої",
    discounts: "Промокоди",
    pages: "Сторінки",
    banners: "Банери",
    blog: "Блог",
    // TASK-441 — гейтиться правом `media:read`, як і решта пунктів після
    // TASK-334/406.
    media: "Медіатека",
    orders: "Замовлення",
    // TASK-370 — екран повернень існує з TASK-340, але потрапити на нього можна
    // було лише вручну набравши /returns. Гейтиться правом `returns:read`.
    returns: "Повернення",
    reviews: "Відгуки",
    messages: "Повідомлення",
    // «Клієнти», не «Користувачі» — рішення власника 2026-09-30 (TASK-1058).
    users: "Клієнти",
    // TASK-480 — службові акаунти живуть окремо від клієнтів. Гейтиться
    // `staff:read`, правом без гранту: його тримають лише власник і заступники.
    // «Співробітники», не «Персонал» — рішення власника 2026-09-30 (TASK-1059).
    staff: "Співробітники",
    subscribers: "Підписники",
    contentMap: "Де що на сайті",
    siteContact: "Контакти",
    seoSettings: "SEO",
    searchIndex: "Пошук",
    faq: "FAQ",
    // TASK-318 — gated by `audit:read`, a key nobody can be granted (TASK-475).
    auditLog: "Журнал дій",
    // TASK-692 — звіти за період (план 188). Гейтиться `analytics:read`; гроші
    // в них — окремо, правом `analytics:revenue`.
    analytics: "Звіти",
    // TASK-644 — гейтиться правом `settings:delivery`.
    delivery: "Доставка",
    // TASK-676 — гейтиться правом `settings:notifications`.
    notifications: "Сповіщення",
    // TASK-666 (план 186) — блоки головної (/home, екран TASK-662). Гейтиться
    // `home:read` або `home:write`.
    home: "Головна",
  },

  header: {
    title: "Панель керування",
    adminLabel: "Адміністратор",
    openMenu: "Відкрити меню",
    // Account menu (TASK-317) — the header used to be an email and a logout
    // button, with no way to reach your own profile at all.
    accountMenu: "Меню акаунта",
    profile: "Мій профіль",
    roleOwner: "Власник",
    roleManager: "Менеджер",
    // Wave 198 (TASK-1034): a deputy admin's role line in the account menu and
    // badge — they used to get no label at all.
    roleAdmin: "Адміністратор",
    // «Довідка розділу» (TASK-1034/1035) — the header button and its sheet.
    sectionHelp: "Довідка розділу",
    sectionHelpTitle: (section: string) => `Довідка · ${section}`,
    sectionHelpWhat: "Що тут робиться",
    sectionHelpRights: "Ваші права тут",
    sectionHelpAllRights: "Ви маєте всі права в цьому розділі.",
    sectionHelpNoRightNeeded: "Окремого права тут не потрібно.",
    sectionHelpCan: (rights: string) => `Ви можете ${rights}.`,
    sectionHelpCannot: (rights: string, staffSection: string) =>
      `${rights.charAt(0).toUpperCase()}${rights.slice(1)} не можете — попросіть власника додати право в розділі «${staffSection}».`,
    // TASK-1014 — /auth/me/permissions failed: an empty panel with a reason.
    permissionsErrorTitle: "Не вдалося завантажити ваші права",
    permissionsErrorBody:
      "Без них панель не знає, які розділи й кнопки вам показати, тому меню тимчасово порожнє. Ваш доступ не змінився — перевірте з'єднання й спробуйте ще раз.",
    // TASK-528 + TASK-974 — the refresh cookie is gone while you were working.
    sessionExpiredTitle: "Сесія закінчилась",
    sessionExpiredBody:
      "З міркувань безпеки ми вийшли з вашого акаунта. Увійдіть знову — після входу ви повернетесь на цю саму сторінку. Незбережені зміни в формі можуть загубитися.",
    sessionExpiredAction: "Увійти знову",
    // The «Повернення» nav counter: requests still REQUESTED. Here and not in
    // `nav`, whose values are all labels (content-map test reads them as such).
    newReturnsBadgeAria: (n: number) =>
      `${countLabel(n, ["нова заявка", "нові заявки", "нових заявок"])} на повернення`,
    // «Сценарії» in «Довідка розділу» (TASK-2526): end-to-end jobs as steps.
    sectionHelpTabAbout: "Про розділ",
    sectionHelpTabScenarios: "Сценарії",
    scenariosHere: "Для цього екрана",
    scenariosAll: "Усі сценарії",
    scenarioStep: (n: number, total: number) => `Крок ${n} з ${total}`,
    scenarioExpect: "Що має статись:",
    scenarioOpenScreen: "Відкрити екран",
    scenarioYouAreHere: "Ви тут",
    scenarioOutsidePanel: "Поза адмінкою",
    scenarioNeedsRight: (phrase: string) =>
      `Потрібне право «${phrase}» — попросіть власника.`,
    scenarioOwnerOnly: "Цей крок робить власник магазину.",
    // «Вести мене» (TASK-2570): a scenario pinned as a panel under the screen.
    scenarioPin: "Закріпити",
    scenarioPanelLabel: (title: string) => `Сценарій: ${title}`,
    scenarioNext: "Далі",
    scenarioUnpin: "Закрити сценарій",
    scenarioStepShort: (n: number, total: number) => `${n}/${total}`,
    scenarioPanelExpand: "Показати крок",
    scenarioPanelCollapse: "Сховати крок",
    // TASK-2528 — «Про розділ» on the dashboard brings back the hidden
    // «Запуск магазину» list (owner and admins, while a step is still open).
    sectionHelpLaunchRestore: "Показати список «Запуск магазину»",
    sectionHelpLaunchRestoreError:
      "Не вдалося показати список. Спробуйте ще раз.",
  },

  login: {
    metaTitle: "Вхід — Адмін-панель",
    metaDescription: "Увійдіть до адмін-панелі магазину мобільних аксесуарів.",
    heading: "Адмін-панель",
    subtitle: "Увійдіть, щоб керувати магазином",
    email: "Електронна пошта",
    password: "Пароль",
    signIn: "Увійти",
    signingIn: "Вхід…",
    emailInvalid: "Введіть коректну електронну пошту",
    passwordRequired: "Вкажіть пароль",
    errorNotAdmin: "Цей акаунт не має прав адміністратора.",
    errorInvalid: "Невірний email або пароль.",
    errorGeneric: "Щось пішло не так. Спробуйте ще раз.",
    // Wave 198 (TASK-1036 + TASK-974) — arrived from «Сесія закінчилась».
    sessionExpired:
      "Сесія закінчилась. Увійдіть знову — і ви повернетесь на сторінку, де працювали.",
  },

  // Support escape hatch on the login form (TASK-287). The API answers every
  // failed login with the same generic message — it never says "your account is
  // deactivated" — so the form always offers a way to reach a human. Shown to
  // everyone; it discloses nothing about any account.
  authSupport: {
    loginTrouble: "Проблеми зі входом?",
    contactLink: "Напишіть у підтримку",
  },

  dashboard: {
    metaTitle: "Панель — Адмін",
    heading: "Огляд",
    updatedAt: (time: string) => `Оновлено ${time}`,
    // TASK-1037: «Спробуйте ще раз» is the «Повторити» button beside it now.
    loadError: "Не вдалося завантажити показники.",
    quickActions: "Швидкі дії",
    addProduct: "Додати товар",
    viewOrders: "Переглянути замовлення",
    manageUsers: "Керувати клієнтами",
    totalRevenue: "Загальна виручка",
    revenueLifetime: "За весь час (лише оплачені замовлення)",
    revenue30: "Виручка (30 днів)",
    last30: "Останні 30 днів",
    unrealizedRevenue: "Очікувана виручка",
    unrealizedLifetime: "Замовлено, ще не оплачено",
    unrealizedRevenue30: "Очікувана (30 днів)",
    totalOrders: "Усього замовлень",
    awaitingFulfilment: (n: number) => `${n} очікують обробки`,
    totalUsers: "Усього користувачів",
    registeredCustomers: "Зареєстровані клієнти",
    revenueTrend: "Динаміка виручки",
    ordersByStatus: "Замовлення за статусом",
    revenueTooltip: "Виручка",
    date: "Дата",
    lowStock: "Низький запас",
    product: "Товар",
    stock: "Вільний залишок",
    soldOut: "Розпродано",
    stockHint:
      "Скільки одиниць товару можна продати прямо зараз. Це число вже враховує " +
      "товари з непідтверджених/необроблених замовлень — вони віднімаються одразу " +
      "при оформленні замовлення, а не при відправці.",
    noLowStock: "Немає товарів із низьким запасом.",
    topProducts: "Топ товари за виручкою",
    // TASK-684: the same list for somebody without `analytics:revenue` — the API
    // withholds the sums and ranks by units, so the heading must not say
    // «за виручкою».
    topProductsByUnits: "Топ товари за кількістю продажів",
    unitsSold: "Продано, шт.",
    rank: "#",
    noTopProducts: "Немає даних про продажі.",
    // Needs-action widget + sidebar badges (TASK-248).
    needsActionHeading: "Потребує дії",
    needsActionAllClear: "Все під контролем — нічого не очікує на дію.",
    needsActionLoadError: "Не вдалося завантажити список дій.",
    needsActionNewOrders: "Нові замовлення",
    needsActionPendingReviews: "Відгуки на модерації",
    needsActionUnpaidInTransit: "Очікують оплати",
    needsActionFailedMails: "Помилки надсилання пошти",
    // TASK-251: 5th needs-action card — orders sitting too long in PENDING.
    needsActionPendingOver48h: "Довго в очікуванні (>48 год)",
    // TASK-446: 6th card. It counts SITUATIONS to look at, not reviews — a
    // product that collected a burst of ratings in an hour, an address behind a
    // run of 1★ — so the label is «сигнали», not a number of відгуків. An
    // operator reading it as "N reviews to moderate" would go looking for N rows
    // that do not exist, and would not go looking for the burst that does.
    needsActionRatingAbuse: "Сигнали накрутки оцінок",
    // TASK-470: 7th card. Рахує ЗАМОВЛЕННЯ, а не позиції — плитка відповідає на
    // питання «скільком покупцям, можливо, треба подзвонити», а замовлення з
    // трьома зниклими позиціями — це один дзвінок. Скасовані й повернуті сюди не
    // потрапляють: їхній залишок повернувся тому, що вони закінчились.
    //
    // Це єдиний у системі сигнал, на який більше ніщо не реагує: покупцю
    // автоматично нічого не надсилається (рішення власника B-1 п.3), тож плитка
    // і є всім сповіщенням.
    needsActionUnavailableItems: "Недоступні позиції",
    // TASK-352 (рішення B-11 №3): пізня оплата вже скасованого замовлення —
    // гроші отримано, замовлення скасоване; повернути гроші чи відновити
    // замовлення вирішує оператор, автоматично не робиться нічого.
    needsActionPaidAfterCancel: "Оплачено після скасування",
    // Sidebar count-badge aria labels (mirror messages.unreadBadgeAria).
    newOrdersBadgeAria: (n: number) => `${n} нових замовлень`,
    pendingReviewsBadgeAria: (n: number) => `${n} відгуків на модерації`,
    // Dashboard metrics v2 (TASK-249) — AOV, repeat-buyer rate, tooltips.
    averageOrderValue30: "Середній чек (30 днів)",
    averageOrderValue30Sub: "Виручка ÷ кількість оплачених замовлень",
    averageOrderValue30Tooltip:
      "Скільки в середньому витрачає покупець за одне оплачене замовлення за " +
      "останні 30 днів. Допомагає зрозуміти, чи варто піднімати поріг безкоштовної доставки.",
    repeatBuyerRate: "Повторні покупці (весь час)",
    repeatBuyerRateSub: "Частка клієнтів із 2+ замовленнями",
    repeatBuyerRateTooltip:
      "Частка клієнтів, які оформили 2 і більше замовлень (скасовані не рахуються) за " +
      "весь час роботи магазину. Показує, чи повертаються покупці.",
    repeatBuyerRate90: "Повторні покупці (90 днів)",
    repeatBuyerRate90Sub: "Серед замовлень за останні 90 днів",
    repeatBuyerRate90Tooltip:
      "Те саме, але лише серед замовлень за останні 90 днів — показує свіжу динаміку " +
      "повернення покупців, а не історію за весь час.",
    unrealizedRevenueTooltip:
      "Сума активних замовлень, які покупець ще не оплатив (наприклад, накладений " +
      "платіж Нової Пошти, який ще не інкасовано).",
    unrealizedRevenue30Tooltip:
      "Те саме, але лише замовлення за останні 30 днів.",
    // TASK-251: processing-speed stat card.
    averageProcessingTime: "Середній час обробки",
    averageProcessingTimeSub: "Від оформлення до відправлення (30 днів)",
    averageProcessingTimeTooltip:
      "Скільки в середньому минає від моменту оформлення замовлення до його першої " +
      "відправки, за останні 30 днів. Показує, чи пришвидшується обробка замовлень.",
    metricInfoAria: (label: string) => `Що означає «${label}»`,
    lastOrders: "Останні замовлення",
    noLastOrders: "Замовлень ще немає.",
    // TASK-262: traffic card (links out to Umami — no numbers rendered here).
    trafficHeading: "Відвідуваність",
    trafficSubtext: "Трафік, конверсії та воронка продажів — в Umami.",
    // Decorative "→" is rendered separately in an aria-hidden span (a11y).
    trafficOpenLink: "Відкрити Umami",
    trafficNotConfigured: "Ще не підключено. Зверніться до розробника.",
    trafficOpenLinkAria: "Відкрити Umami у новій вкладці",
    // TASK-380: the card now shows real numbers when the analytics proxy is
    // configured. «Недоступно» is a deliberate third state — zeroes here would
    // read as "the shop lost all its visitors".
    trafficRange: "за 7 днів",
    trafficVisitors: "Відвідувачі",
    trafficPageviews: "Перегляди сторінок",
    trafficBounceRate: "Пішли одразу",
    trafficAvgVisit: "Середній візит",
    trafficUnavailable:
      "Дані аналітики зараз недоступні. Перевірте, чи працює Umami.",
    trafficLoading: "Завантажуємо дані…",
    // TASK-693 (ревʼю): не відповів наш власний API — це не «не підключено».
    trafficLoadError: "Не вдалося завантажити відвідуваність.",
    trafficDeltaUp: (percent: number) => `+${percent}% до попередніх 7 днів`,
    trafficDeltaDown: (percent: number) => `${percent}% до попередніх 7 днів`,
    trafficSeconds: (seconds: number) => `${seconds} с`,
    // TASK-430: the top-products rows are links to the read-only product card.
    // A metric an owner clicks is a question about the position, not an intent to
    // edit it — the card is where the answer is.
    topProductLinkAria: (name: string) => `Відкрити картку товару «${name}»`,
    // TASK-613 (граничний випадок E-22): нова заявка на повернення сигналить
    // із головної, а не лише з розділу «Повернення».
    needsActionNewReturns: "Нові заявки на повернення",
    // TASK-613: the tile's count comes from its own request, so it can be
    // unknown while the rest of the widget is not. A «0» there would read as
    // «no new returns» — the placeholder says the number is missing instead.
    needsActionCountPending: "Кількість завантажується",
    needsActionCountFailed: "Не вдалося отримати кількість",
    // Хвиля 198 (TASK-1037, П1–П4). The «→» of the card links is drawn in an
    // aria-hidden span, so the link is read as its words only.
    lastOrdersLoadError: "Не вдалося завантажити замовлення.",
    allOrdersLink: "Усі замовлення",
    allLowStockLink: "Усі з низьким залишком",
    // TASK-693: картка відвідуваності веде на «Звіти» з тим самим вікном
    // (7 днів), щоб два числа на двох екранах збігалися.
    trafficMore: "Детальніше",
    trafficMoreAria: "Детальніше про відвідуваність — звіти за 7 днів",
    // TASK-1090: сповіщення в Telegram, які так і не дійшли, — окремо від
    // пошти. Плитка веде на /settings/notifications, де видно, який чат
    // відпав.
    needsActionFailedTelegram: "Telegram не доставив",
    // TASK-2528 — «Запуск магазину»: eight steps the server marks done from the
    // shop's own data. Owner and admins only; «Сховати» is one flag per shop and
    // «Довідка розділу» on this page brings the list back.
    launchTitle: "Запуск магазину",
    launchProgress: (done: number, total: number) =>
      `Виконано ${done} з ${total}`,
    launchHide: "Сховати",
    launchStepsAria: "Кроки запуску магазину",
    // The step's label follows in a visually hidden « «…»», so each of the
    // sixteen actions has a name of its own.
    launchOpenScreen: "Відкрити екран",
    launchShowInScenario: "Показати в сценарії",
    launchPaymentNote:
      "Оплата при отриманні працює завжди. Оплату карткою підключає розробник у налаштуваннях сервера.",
    launchLoadError: "Не вдалося завантажити список «Запуск магазину».",
    launchHidden:
      "Список «Запуск магазину» сховано. Повернути його можна в «Довідка розділу» на цій сторінці.",
    launchHideError: "Не вдалося сховати список. Спробуйте ще раз.",
    // Read as `ui3("dashboard", "launchSteps", key)` by
    // `features/launch-checklist/model/steps.ts` — one per step of the API.
    launchSteps: {
      contacts: "Контакти: пошта, телефон, години роботи",
      storeIdentity: "Назва магазину й логотип",
      legalPages: "Юридичні сторінки без заглушок",
      delivery: "Способи доставки",
      category: "Категорія на сайті",
      product: "Товар на сайті: фото, ціна, залишок",
      firstOrder: "Пробне замовлення",
      secondStaff: "Другий співробітник",
    },
  },

  // Shared field rules and server field errors (TASK-1984, forms convention
  // Rules 5–6): the defaults of `phoneField`, `emailField` and
  // `applyServerFieldErrors` in `shared/lib`. Same texts as the storefront's
  // `dict.forms`.
  forms: {
    phoneInvalid: "Вкажіть коректний номер телефону",
    emailInvalid: "Вкажіть коректну електронну пошту",
    tooLong: "Задовге значення",
    required: "Обов'язкове поле",
    invalid: "Перевірте це поле",
  },

  common: {
    save: "Зберегти",
    saving: "Збереження…",
    saveChanges: "Зберегти зміни",
    cancel: "Скасувати",
    edit: "Редагувати",
    delete: "Видалити",
    close: "Закрити",
    loading: "Завантаження…",
    actions: "Дії",
    view: "Переглянути",
    previous: "Попередня",
    next: "Наступна",
    pageOf: (page: number, total: number) => `Сторінка ${page} з ${total}`,
    active: "Активний",
    inactive: "Неактивний",
    activate: "Активувати",
    deactivate: "Деактивувати",
    signOut: "Вийти",
    // Table column sorting (TASK-147).
    sortByAria: (col: string) => `Сортувати за: ${col}`,

    // Shared table chrome: toolbar, refresh, row selection (TASK-353).
    // Lives in `common` because every admin table uses the same strings —
    // a per-widget copy would drift the moment one of them is reworded.
    table: {
      refresh: "Оновити",
      refreshing: "Оновлення…",
      refreshed: "Дані оновлено",
      refreshAria: "Оновити дані таблиці",
      searchPlaceholder: "Пошук…",
      selectAll: "Вибрати всі рядки на сторінці",
      selectedCount: (count: number) => `Вибрано: ${count}`,
      clearSelection: "Зняти вибір",

      // One search, one filter idiom, one page size (TASK-423). These strings
      // are the reason the shared controls can be dropped into a table without
      // it inventing its own copy — which is how the panel ended up with four
      // different search behaviours in the first place.
      searchLabel: "Пошук",
      clearFilterAria: (filter: string, value: string) =>
        `Прибрати фільтр «${filter}: ${value}»`,
      clearAllFilters: "Скинути фільтри",
      pageSizeLabel: "Рядків",
      // Shown instead of «нічого не знайдено» when filters (not a search term)
      // are what emptied the table: the operator needs the cause, not the fact.
      emptyFiltered: "За поточними фільтрами нічого не знайдено",
    },
    // Хвиля 191: дія без права не рендериться (не сіра кнопка). Цей рядок стоїть
    // там, де без неї лишилося б порожнє місце, — щоб відсутність контролу
    // читалась як «так задумано», а не як поломка.
    viewOnly: "Ви можете переглядати, але не змінювати.",
    // TASK-812: heading of the shared AlertDialog confirm (replaces window.confirm).
    confirmTitle: "Підтвердіть дію",

    // Хвиля 198 (TASK-1043): the ONE table registry every admin list is built
    // on — shared/ui/data-registry. Screen-specific words (what is counted, the
    // search fields, the default view's name) come from each screen's block; the
    // chrome around them lives here so it cannot drift between twenty lists.
    registry: {
      quickViewsLabel: "Швидкі види",
      filters: "Фільтри",
      // Read after the visible «Фільтри» and its badge: «Фільтри, застосовано: 2».
      filtersApplied: (count: number) => `, застосовано: ${count}`,
      columns: "Колонки",
      view: (name: string) => `Вид: ${name}`,
      clearAll: "Скинути все",
      removeChipAria: (label: string) => `Прибрати фільтр «${label}»`,

      summarySort: (label: string) => `Сортування: ${label}`,
      summaryUpdated: (time: string) => `оновлено ${time}`,

      // Filter side sheet. Edits stay a draft until «Показати…» — the caller
      // supplies that label because only it knows the count.
      sheetTitle: "Фільтри",
      sheetReset: "Скинути",
      rangeFrom: "від",
      rangeTo: "до",
      rangeFromAria: (legend: string) => `${legend}: від`,
      rangeToAria: (legend: string) => `${legend}: до`,
      dateFrom: "з",
      dateTo: "до",
      newTag: "нове",

      // «Колонки»
      columnsCaption: "Колонки — перетягніть, щоб змінити порядок",
      columnLocked: (label: string) => `${label} (завжди)`,
      moveColumnAria: (label: string) =>
        `Перемістити колонку «${label}»: стрілки вгору або вниз`,
      columnMoved: (label: string, position: number, total: number) =>
        `«${label}»: позиція ${position} з ${total}`,
      density: "Щільність",
      densityComfortable: "Звичайна",
      densityCompact: "Компактна",
      resetWidths: "Скинути ширину колонок",
      resetDefaults: "Скинути до стандартних",
      // Says «у цьому браузері», not «у вашому профілі»: until the per-user
      // settings API exists (TASK-1044) the settings ARE in this browser. Flip
      // this one string when the server store lands.
      columnsFootnote:
        "Ширину змінюйте, перетягуючи межу колонки в шапці. Налаштування зберігаються в цьому браузері.",
      resizeColumnAria: (label: string) => `Ширина колонки «${label}»`,
      widthPx: (px: number) => `${px} px`,

      // «Вид»
      myViews: "Мої види",
      saveView: "Зберегти поточний вид…",
      manageViews: "Керувати видами…",
      viewsFootnote:
        "Вид — це фільтри, колонки, їхня ширина й сортування разом. Зберігається в цьому браузері.",
      saveViewTitle: "Зберегти вид",
      viewNameLabel: "Назва виду",
      viewNameRequired: "Вкажіть назву виду",
      manageViewsTitle: "Керувати видами",
      renameViewAria: (name: string) => `Назва виду «${name}»`,
      deleteViewAria: (name: string) => `Видалити вид «${name}»`,
      noSavedViews: "Збережених видів ще немає.",

      // «Експорт» — offers only the formats a screen passes in.
      exportLabel: "Експорт",
      exportWhat: "Що вивантажити",
      exportFound: (countLabel: string) => `Знайдені — ${countLabel}`,
      exportSelectedOnly: "Лише вибрані",
      exportCsv: "CSV",
      exportXlsx: "Excel (XLSX)",
      exportFootnote: "Лише видимі колонки, у тому самому порядку.",

      // Bulk bar
      bulkSelected: (countLabel: string) => `Вибрано ${countLabel}`,
      bulkExportSelected: "Експорт вибраних",
      bulkKeptHint: "Вибір зберігається, коли гортаєте сторінки",
      bulkMoreAria: "Інші дії з вибраними",

      // Table
      selectRowAria: (label: string) => `Вибрати «${label}»`,
      rowActionsAria: (label: string) => `Дії: ${label}`,
      totalsOnPage: (countLabel: string) => `Разом на сторінці: ${countLabel}`,
      noResults: (query: string) => `Нічого не знайдено за запитом «${query}».`,
      // Rows with a detail panel (wave 198, AuditLogProposal Ж2).
      expandRowAria: (label: string) => `Деталі: ${label}`,

      // TASK-2539: «Скасувати останню масову дію» on every registry with an
      // undoable bulk action (named like the product one, TASK-837), and the
      // list an irreversible bulk action shows before it runs.
      undoLabel: "Скасувати останню масову дію",
      // A step of the undo answered 404: a row (or the group it returns to) was
      // deleted meanwhile, so that step cannot be replayed.
      undoMissing: (restored: number, missing: number) =>
        `Масову дію скасовано частково: повернуто ${restored}, не повернуто ${missing} — частину записів або те, до чого їх повертали, уже видалено. Перевірте ці записи вручну.`,
      cannotUndo: "Кнопки «Скасувати» після цієї дії не буде",
      andMore: (count: number) => `і ще ${count}`,
      confirmListAria: "Що зміниться",
      // TASK-2530: a registry that remembers its selection in this browser.
      bulkKeptPersistedHint:
        "Вибір зберігається між сторінками, після масової дії й перезавантаження",
    },
    // TASK-1978: the accessible name of a bare «ⓘ» (shared/ui/info-hint) —
    // the explanation itself is its description.
    infoHintAria: "Пояснення",
  },

  // --- Products (TASK-115) ----------------------------------------------------
  products: {
    // Per-product add-on exceptions, embedded in the product form (TASK-174).
    addonDeltas: {
      heading: "Додаткові послуги цього товару",
      hint:
        "Товар автоматично успадковує послуги своєї категорії. Тут — лише винятки саме для нього: " +
        "власна ціна, прибрана послуга або ексклюзивна послуга тільки для цього товару.",
      badgeTemplate: "з шаблону",
      badgeOverridden: "перевизначено",
      badgeExclusive: "ексклюзив",
      actionOwnPrice: "Власна ціна",
      actionRemove: "Прибрати",
      actionRevert: "Скасувати виняток",
      actionAdd: "Додати ексклюзивну",
      addPickerPlaceholder: "Оберіть послугу…",
      addPickerAria: "Оберіть послугу, ексклюзивну для цього товару",
      ownPriceLabel: (name: string) => `Власна ціна для послуги «${name}»`,
      removedHeading: "Прибрані для цього товару",
      emptyResolved:
        "Для цього товару зараз не пропонується жодної послуги. Задайте шаблон на його категорії або додайте ексклюзивну нижче.",
      loadError: "Не вдалося завантажити послуги товару. Спробуйте ще раз.",
      toastSaved: "Виняток збережено",
      toastReverted: "Виняток скасовано — товар знову успадковує категорію",
      toastFailed: "Не вдалося зберегти виняток",
      // TASK-1984: shown under the price field (it was a toast).
      priceInvalid:
        "Вкажіть ціну: 0 або більше, до двох знаків після коми — напр. 199,50",
      // TASK-442 — на сторінці створення успадкування ще нема від чого рахувати
      // (шаблон застосовується до рядка, якого ще не існує), тож лишається саме
      // те, що має сенс наперед: ексклюзивні послуги цього товару.
      stagedHint:
        "Тут можна одразу підібрати послуги, ексклюзивні для цього товару — вони збережуться " +
        "разом із ним. Успадковані з категорії з'являться на сторінці редагування.",
      stagedEmpty: "Ексклюзивних послуг поки не додано.",
    },
    metaTitle: "Товари — Адмін",
    metaTitleNew: "Створення товару — Адмін",
    metaTitleEdit: "Редагування товару — Адмін",
    metaTitlePreview: "Огляд товару — Адмін",
    heading: "Товари",
    add: "Додати товар",
    // Wave 198: names the fields the admin search really reads (TASK-406 added SKU).
    searchPlaceholder: "Назва, опис або артикул (SKU)…",
    searchAria: "Пошук товарів",
    loadError: "Не вдалося завантажити товари. Спробуйте ще раз.",
    empty: "Товарів ще немає. Створіть свій перший товар.",
    colName: "Назва",
    colCategory: "Категорія",
    colPrice: "Ціна",
    colStatus: "Статус",
    colCreated: "Створено",
    // TASK-254: composite stock column — available (free-to-sell) / reserved
    // (tied up in unshipped orders) / physical (on the shelf = available + reserved).
    // The sortable header uses the generic dict.common.sortByAria(label) helper.
    colStock: "Залишок",
    // TASK-408: three numbers in one column need the arithmetic spelled out, or
    // «Фізично» reads as a fourth independent figure the operator has to reconcile.
    colStockHint:
      "Вільно — можна продати зараз. Резерв — уже в непідтверджених і необроблених замовленнях, чекає відправки. " +
      "На складі — фізично є: вільно + резерв. Раніше колонка називалась «Вільно / Резерв / Фізично».",
    // Bulk activate / deactivate over the on-screen selection (TASK-355).
    bulk: {
      deactivate: (count: number) => `Приховати (${count})`,
      // Blast radius spelled out: deactivating hides the products from the
      // storefront, and the count is the reason this prompt exists.
      deactivateConfirm: (count: number) =>
        `Приховати ${countLabel(count, ["товар", "товари", "товарів"])}? Вони зникнуть із вітрини.`,
      announceSaving: (count: number) => `Збереження ${count} тов.…`,
      announceDone: (count: number, isActive: boolean) =>
        isActive
          ? `Активовано товарів: ${count}`
          : `Деактивовано товарів: ${count}`,
      announceFailed: "Не вдалося змінити статус товарів",

      // «Перемістити до групи» (TASK-423) — the bulk action the product list was
      // missing. A variant group only means anything once EVERY position in it
      // points at the same group, so doing it one product at a time left the
      // family half-formed in between.
      groupDialogTitle: "Перемістити до групи",
      groupDialogDescription: (count: number) =>
        `Обрані товари (${count}) буде додано до однієї групи варіантів. ` +
        `Оберіть «Без групи», щоб вивести їх із поточної.`,
      groupDialogLabel: "Група варіантів",
      groupDialogPlaceholder: "Почніть вводити назву групи…",
      groupDialogEmpty: "Групи не знайдено",
      groupNone: "Без групи",
      groupSubmit: "Перемістити",
      announceGroupSaving: (count: number) => `Переміщення ${count} тов.…`,
      announceGroupDone: (count: number) => `Переміщено товарів: ${count}`,
      announceGroupFailed: "Не вдалося перемістити товари",

      // «Задати колір» (TASK-487) — колір є найсильнішим фасетом в аксесуарах,
      // але заповнювати його по одному товару не брався ніхто: він приходить як
      // вісь варіанта, а форма товару редагує одну позицію за раз. Пишеться
      // одразу у два місця — у вісь (звідки кружечки кольорів на картці) і в
      // характеристику «Колір» (звідки фільтр у каталозі).
      colorDialogTitle: "Колір обраних товарів",
      colorDialogDescription: (count: number) =>
        `Колір буде записано для ${count} тов. — і як вісь варіанта, і як ` +
        `характеристику «Колір», за якою каталог фільтрує. Порожнє поле прибирає колір.`,
      colorDialogLabel: "Колір",
      colorDialogPlaceholder: "Напр. Чорний",
      colorDialogHint:
        "Пишіть так, як покупець побачить це на вітрині: «Чорний», «Темно-синій», «Прозорий».",
      colorClear: "Прибрати колір",
      colorSubmit: "Записати",
      colorClearConfirm: (count: number) =>
        `Прибрати колір у ${count} тов.? Вони зникнуть із фільтра за кольором.`,
      announceColorSaving: (count: number) =>
        `Запис кольору для ${count} тов.…`,
      announceColorDone: (count: number) => `Змінено колір у товарах: ${count}`,
      announceColorCleared: (count: number) =>
        `Прибрано колір у товарах: ${count}`,
      announceColorFailed: "Не вдалося змінити колір товарів",

      // «Скасувати» for the last bulk action (TASK-837, AD-PROD-33). Named like
      // the reorder undo so the two read as the same kind of control.
      undo: "Скасувати останню масову дію",
      announceUndoing: (count: number) => `Повернення ${count} тов.…`,
      announceUndone: (count: number) =>
        `Масову дію скасовано, повернуто товарів: ${count}`,
      announceUndoFailed:
        "Не вдалося скасувати масову дію повністю. Спробуйте ще раз.",
      // Said once the write lands and an undo is on offer — it names the control
      // by its label, as the reorder commit announcement does.
      announceUndoAvailable: (count: number, undoLabel: string) =>
        `Готово, змінено товарів: ${count}. Щоб повернути, як було, скористайтеся кнопкою «${undoLabel}».`,
      // TASK-2573: a bulk show writes only ready products; the rest are named.
      skippedItem: (name: string, reasons: string) => `«${name}» — ${reasons}`,
      skippedNotShown: (count: number, list: string, more: number) =>
        `Не показано ${countLabel(count, ["товар", "товари", "товарів"])}: ${list}` +
        (more > 0 ? ` і ще ${more}` : ""),
      // TASK-2531: a new colour family is created straight from the move dialog.
      groupCreateOption: (name: string) => `Створити групу «${name}»`,
      groupCreating: (name: string) => `Створюємо групу «${name}»…`,
    },
    back: "← Товари",
    createHeading: "Створення товару",
    editHeading: "Редагування товару",
    createSubmit: "Створити товар",
    loadOneError: "Не вдалося завантажити товар. Спробуйте ще раз.",
    // TASK-362: photo column + status/stock filters for the restock worklist.
    colPhoto: "Фото",
    noPhoto: "без фото",
    filterStatus: "Статус",
    filterStatusAll: "Будь-який",
    filterStatusActive: "Показується",
    filterStatusHidden: "Приховано",
    filterStock: "Залишок",
    filterStockAll: "Будь-який",
    filterStockOut: "Немає",
    // TASK-361: creation now yields a hidden draft and lands on the edit page.
    // TASK-442: фото, характеристики, сумісність і послуги тепер заповнюються
    // ще до першого збереження, тож на редагуванні лишається сама публікація.
    toastDraftCreated:
      "Чернетку створено. Перевірте готовність і опублікуйте товар.",
    toastCreateFailed: "Не вдалося створити товар",

    // ── Створення товару «усім одразу» (TASK-442) ───────────────────────────
    //
    // Фото/характеристики/сумісність/послуги живуть на `:id`-ендпоінтах, тож
    // після POST /products їх доводиться відтворювати по черзі. Ці рядки — те,
    // що операторка бачить під час цього відтворення.
    createProgress: {
      heading: "Створюємо товар…",
      product: "Товар",
      images: (done: number, total: number) => `Фото (${done} з ${total})`,
      specs: "Характеристики",
      compat: "Сумісні пристрої",
      addons: "Додаткові послуги",
      statusWaiting: "Очікує",
      statusRunning: "Зберігаємо…",
      statusDone: "Готово",
      statusFailed: "Не вдалося",
    },

    // Частковий збій не відкочує нічого: товар уже створено і він прихований —
    // це головне. Лишається сказати, що саме не приземлилось, і сказати так,
    // щоб це прочитали: алерт на сторінці редагування, а не тост, який зникне
    // раніше, ніж операторка догортає до потрібної панелі.
    createCarryover: {
      heading: "Товар створено, але не все збереглося",
      intro:
        "Товар уже в списку й лишається прихованим. Нижче — те, що не вдалося перенести: " +
        "доробіть це просто тут, решта вже на місці.",
      images: (names: string[]) => `Фото: ${names.join(", ")}`,
      specs: "Характеристики",
      compat: "Сумісні пристрої",
      addons: (names: string[]) => `Додаткові послуги: ${names.join(", ")}`,
      dismiss: "Зрозуміло",
    },
    toastUpdated: "Товар оновлено",
    toastUpdateFailed: "Не вдалося оновити товар",
    // Staff preview of deactivated products (TASK-155)
    // Wave 198 (TASK-1087): the staff OVERVIEW is «Огляд»; the customer view is
    // «Подивитись на сайті» (TASK-670) — two names for two different pages.
    previewLink: "Огляд",
    previewNoImages: "Зображень немає",
    previewCategory: "Категорія",
    previewStock: "Вільний залишок",
    // TASK-254: reserved / physical breakdown next to the free-to-sell залишок.
    previewReserved: "Резерв (у замовленнях)",
    previewPhysical: "Фізично на складі",
    previewSku: "Артикул",
    previewAttributes: "Атрибути",
    previewNoDescription: "Опис відсутній",
    previewActive: "Активний",
    previewInactive: "Деактивований",

    // ── Видалення товару (TASK-427) ─────────────────────────────────────────
    //
    // DELETE /api/products/:id has existed since TASK-140 and had no button
    // anywhere. The copy below has one job: say what the server actually does.
    // An operator who reads «видалити» as «стерти назавжди разом із
    // замовленнями» never touches the button; one who reads it as «приховати»
    // clicks it instead of «Деактивувати» and is surprised that the slug and
    // артикул were freed for a new position. Since TASK-656 the товар comes
    // back from «Видалені» — on its own address and артикул while they are
    // still free, on new ones otherwise (TASK-1829).
    deleteAction: "Видалити",
    deleteHeading: "Видалити товар?",
    deleteDescription: (name: string) =>
      `Товар «${name}» зникне з вітрини й зі списку товарів.`,
    deleteKeeps:
      "Замовлення, у яких він уже є, залишаться цілими — товар зберігається в базі " +
      "саме для них, тому історія й звіти не постраждають.",
    deleteFrees:
      "Його адреса (slug) і артикул звільняться: їх зможе зайняти інший товар. " +
      "Повернути товар можна у виді «Видалені» кнопкою «Відновити» — з рідними " +
      "адресою й артикулом, доки їх ніхто не зайняв; інакше доведеться дати нові.",
    deleteAlternative:
      "Якщо треба лише тимчасово прибрати товар із продажу — закрийте це вікно й " +
      "скористайтеся перемикачем статусу: деактивований товар можна увімкнути будь-коли.",
    deleteConfirm: "Так, видалити",
    deleteToastDone: (name: string) => `Товар «${name}» видалено`,
    deleteToastFailed: "Не вдалося видалити товар",

    // ── Фільтр «видалені» (TASK-427) ────────────────────────────────────────
    //
    // Соft-deleted rows were unreachable from every admin read, so a delete was
    // an action with no way back to its own result. The filter shows the
    // tombstones INSTEAD of the live rows (the API has no mixed mode — the row
    // entity carries no per-product deleted marker to tell them apart).
    filterDeleted: "Видалені",
    deletedBadge: "Видалено",
    // TASK-656 (Т8): the view is no longer read-only — a deleted product can be
    // restored, so the old «повернути їх не можна» promise is gone. The
    // sentence about «Відновити» is `deletedNoticeRestore*` below, shown only
    // to whoever actually has the button.
    deletedNotice:
      "Видалені товари не показуються ні на сайті, ні в пошуку, ні в інших списках адмінки.",

    // ── Картка товару, лише для перегляду (TASK-427) ────────────────────────
    metaTitleCard: "Картка товару — Адмін",
    cardBack: "← Назад до товарів",
    cardEditLink: "Редагувати",
    cardLoadError: "Не вдалося завантажити товар. Спробуйте ще раз.",
    cardNotFound:
      "Товар не знайдено — можливо, його видалили. Перевірте список товарів.",
    cardSectionMain: "Основне",
    cardSectionStock: "Залишки",
    cardSectionDescription: "Опис",
    cardSectionSpecs: "Характеристики",
    cardSectionImages: "Зображення",
    cardSectionAddons: "Додаткові послуги",
    cardSectionCompat: "Сумісні пристрої",
    cardSectionSeo: "SEO",
    cardSectionHistory: "Історія змін",
    cardFieldSlug: "Адреса (slug)",
    cardFieldPrice: "Ціна",
    cardFieldCompareAt: "Стара ціна",
    cardFieldGroup: "Група варіантів",
    cardFieldBrand: "Бренд",
    cardFieldPosition: "Порядок у групі",
    cardFieldCreated: "Створено",
    cardFieldUpdated: "Оновлено",
    cardFieldMetaTitle: "Meta title",
    cardFieldMetaDescription: "Meta description",
    cardEmptyValue: "—",
    cardNoSpecs: "Характеристики ще не заповнені.",
    cardNoAddons: "Для цього товару не пропонується жодної послуги.",
    cardNoCompat: "Сумісність із пристроями не вказана.",
    cardSeoFallback:
      "Порожні поля означають, що вітрина візьме назву та опис товару.",
    cardImageCount: (n: number) => `Фото: ${n}`,

    // Історія змін читається з журналу дій, а він @OwnerOnly() і НЕ є правом,
    // яке можна видати (audit.controller.ts): у ньому дії всіх працівників і
    // персональні дані покупців. Тож менеджер не бачить ані таблиці, ані
    // помилки — бачить цей рядок, який пояснює, чому її тут немає.
    historyOwnerOnly:
      "Історію змін бачать лише власник і адміністратори: журнал дій містить записи " +
      "про роботу всіх працівників і персональні дані покупців.",
    historyEmpty: "Записів про зміни цього товару ще немає.",
    historyLoadError: "Не вдалося завантажити історію змін.",
    historyColWhen: "Коли",
    historyColWho: "Хто",
    historyColWhat: "Дія",
    historyUnknownActor: "невідомо",

    // ── Реєстр товарів (хвиля 198, TASK-1048, ProductsProposal Т1–Т7) ───────
    itemForms: ["товар", "товари", "товарів"],
    summaryFound: "Знайдено",
    viewDefault: "Усі товари",
    viewAll: "Усі",
    viewActive: "Показуються",
    viewHidden: "Приховані",
    viewOut: "Немає в наявності",
    colUpdated: "Оновлено",
    statusShown: "Показується",
    statusHidden: "Приховано",
    stockFree: (count: number) => `${count} вільно`,
    stockNone: "Немає",
    stockReserved: (reserved: number) => `резерв ${reserved}`,
    stockPhysical: (physical: number) => `на складі ${physical}`,
    stockHintFree: "Вільно",
    stockHintFreeText: "— можна продати зараз.",
    stockHintReserved: "Резерв",
    stockHintReservedText:
      "— уже в непідтверджених і необроблених замовленнях, чекає відправки.",
    stockHintPhysical: "На складі",
    stockHintPhysicalText: "— фізично є: вільно + резерв.",
    stockHintRenamed: "Раніше колонка називалась «Вільно / Резерв / Фізично».",
    oldPriceAria: (price: string) => `Стара ціна ${price}`,
    sortNameAsc: "назва, А→Я",
    sortNameDesc: "назва, Я→А",
    sortPriceAsc: "ціна, дешевші спершу",
    sortPriceDesc: "ціна, дорожчі спершу",
    sortStockAsc: "залишок, менший спершу",
    sortStockDesc: "залишок, більший спершу",
    sortCreatedDesc: "створено, нові зверху",
    sortCreatedAsc: "створено, старі зверху",
    rowOpen: "Відкрити",
    rowPreview: "Огляд",
    rowDelete: "Видалити…",
    rowStatusFailed: "Не вдалося змінити статус товару",
    bulkIdleHint:
      "Виберіть рядки, щоб показати чи приховати, перенести в групу або задати колір кількох товарів",
    bulkShow: "Показувати на сайті",
    bulkHide: "Приховати",
    bulkGroup: "У групу…",
    bulkColor: "Колір…",
    toastHidden: (label: string) =>
      `Приховано ${label}. Вони зникли з вітрини.`,
    toastShown: (label: string) => `Показуються на сайті: ${label}.`,
    toastGrouped: (label: string) => `Перенесено в групу: ${label}.`,
    toastColored: (label: string) => `Змінено колір: ${label}.`,
    filterCategory: "Категорія",
    filterCategoryAny: "Будь-яка категорія",
    filterCategoryPlaceholder: "Почніть вводити категорію…",
    filterBrand: "Бренд",
    filterPrice: "Ціна, ₴",
    filterStockIn: "Є",
    filterDevice: "Сумісний пристрій",
    filterDeviceAny: "Будь-який пристрій",
    filterDevicePlaceholder: "Почніть вводити модель…",
    filterNothingFound: "Нічого не знайдено",
    filtersApply: "Показати товари",
    chipStatus: (label: string) => `Статус: ${label}`,
    chipStock: (label: string) => `Залишок: ${label}`,
    chipCategory: (label: string) => `Категорія: ${label}`,
    chipBrand: (label: string) => `Бренд: ${label}`,
    chipDevice: (label: string) => `Пристрій: ${label}`,
    chipPrice: (from: string, to: string) =>
      from && to
        ? `Ціна: ${from}–${to} ₴`
        : from
          ? `Ціна: від ${from} ₴`
          : `Ціна: до ${to} ₴`,
    totalsFree: (count: number) => `${count} вільно`,

    // ── Шапка форми товару (хвиля 198, TASK-1050, Ф1/Ф2) ────────────────────
    editMeta: (sku: string, updated: string) =>
      sku ? `SKU ${sku} · оновлено ${updated}` : `оновлено ${updated}`,
    headerMoreAria: "Інші дії з товаром",
    menuCard: "Картка товару",
    // TASK-670: the admin inspector /products/preview/[slug] — named apart from
    // «Подивитись на сайті» (the storefront preview) so the two are not confused.
    menuOverview: "Огляд товару",

    // ── відновлення видаленого товару (TASK-656, ProductsProposal Т8–Т12) ──
    //
    // POST /products/:id/restore brings a tombstone back HIDDEN, on its own
    // address and артикул. When a live product took one of them meanwhile the
    // API answers 409 with a code naming the field, and nothing is restored
    // until the operator gives a new value — there is no silent suffix. The
    // API does not say WHICH product holds the slot, so the copy says «інший
    // товар» where the artboard names it (deliberate deviation).
    restoreAction: "Відновити",
    restoreActionAria: (name: string) => `Відновити «${name}»`,
    deletedSummary: "Видалених товарів:",
    deletedNoticeRestoreLead: "«Відновити» повертає товар у каталог",
    deletedNoticeRestoreHidden: "прихованим",
    deletedNoticeRestoreTail:
      "— він зʼявиться на сайті, коли ви ввімкнете «Показувати на сайті».",
    deletedNoticeNoRight:
      "Повернути видалений товар може працівник із правом видаляти товари.",
    restoreTitle: "Відновити товар?",
    restoreLeadBefore: (name: string) => `«${name}» повернеться в каталог`,
    restoreLeadHidden: "прихованим",
    restoreLeadAfter:
      ": на сайті його не буде, доки ви не ввімкнете «Показувати на сайті».",
    restoreAddress: "Адреса",
    restoreSku: "Артикул",
    restoreNoSku: "без артикула",
    restoreHint:
      "Повертаємо рідні адресу й артикул. Ціна, залишок, фото й характеристики — як були до видалення.",
    restoreConfirm: "Відновити",
    restoreBusy: "Відновлюємо…",
    restoreToastDone: (name: string) =>
      `«${name}» відновлено — він прихований.`,
    restoreToastOpen: "Відкрити картку",
    restoreErrorTitle: "Товар не відновлено",
    restoreErrorGone:
      "Цього товару вже немає серед видалених — можливо, його щойно відновив хтось інший. Список оновлено.",
    // TASK-1831: answered by the API's PRODUCT_CATEGORY_GONE, not guessed.
    // The dialog cannot re-file a tombstone, so it says what CAN be done.
    restoreErrorCategory:
      "Категорію цього товару видалено, тож повернути його нікуди. Перенести видалений товар в іншу категорію звідси не можна — якщо він потрібен, створіть його заново в потрібній категорії. Нічого не змінилося.",
    restoreErrorForbidden:
      "У вас немає права відновлювати товари. Нічого не змінилося.",
    restoreErrorGeneric:
      "Не вдалося відновити товар. Нічого не змінилося — спробуйте ще раз.",
    conflictTitleSlug: "Адреса вже зайнята",
    conflictTitleSku: "Артикул уже зайнятий",
    conflictTitleBoth: "Адреса й артикул уже зайняті",
    // The lead is split around the address / артикул, which Т10 sets in mono.
    conflictLeadSlugBefore: "Поки товар був видалений, адресу",
    conflictLeadSlugAfter:
      "отримав інший товар. Дайте відновленому товару нову адресу.",
    conflictLeadSkuBefore: "Поки товар був видалений, артикул",
    conflictLeadSkuAfter:
      "отримав інший товар. Дайте відновленому товару новий артикул.",
    conflictLeadBothBefore: "Поки товар був видалений, адресу",
    conflictLeadBothMiddle: "і артикул",
    conflictLeadBothAfter:
      "отримали інші товари. Дайте відновленому товару нову адресу й новий артикул.",
    conflictStillDeleted: "Товар поки лишається видаленим.",
    conflictNewSlug: "Нова адреса",
    conflictNewSku: "Новий артикул",
    conflictSlugUrl: (host: string, slug: string) => `${host}/products/${slug}`,
    // Appended after « · » to the address hint — hence lowercase (Т10).
    conflictSkuKept: (sku: string) =>
      `артикул ${sku} вільний — лишиться як був.`,
    conflictSlugKept: (slug: string) =>
      `Адреса /products/${slug} вільна — лишиться як була.`,
    conflictSlugRequired: "Вкажіть нову адресу",
    conflictSlugPattern:
      "Лише малі латинські літери, цифри й дефіси, без дефіса на початку чи в кінці",
    conflictSlugMax: "Адреса має містити не більше 255 символів",
    conflictSlugSame: "Цю адресу вже зайнято — вкажіть іншу",
    conflictSkuRequired: "Вкажіть новий артикул",
    conflictSkuMax: "Артикул має містити не більше 50 символів",
    conflictSkuSame: "Цей артикул уже зайнято — вкажіть інший",
    conflictConfirmSlug: "Відновити з новою адресою",
    conflictConfirmSku: "Відновити з новим артикулом",
    conflictConfirmBoth: "Відновити з новими даними",
    // Т8: the totals row and the date cell of the deleted view — the date
    // is the tombstone's `deletedAt` (TASK-1830).
    deletedTotalsOnPage: (count: number) => `Видалених на сторінці: ${count}`,
    deletedOn: (date: string) => `видалено ${date}`,

    // ── сортування «Видалених» за датою видалення (TASK-656) ──
    // Т8 spells the default «дата видалення, нові вгорі» — the artboard's own
    // wording, kept even though the older sort labels say «зверху».
    sortDeletedDesc: "дата видалення, нові вгорі",
    sortDeletedAsc: "дата видалення, старі вгорі",

    // ── дата й автор видалення (TASK-1830) ──
    // In «Видалені» the «Оновлено» column shows — and sorts by — the
    // deletion date; the sort button says so.
    colDeletedSortHint: "У виді «Видалені» — дата видалення товару.",

    // ── ревʼю хвостів 185 U ──
    // 409 PRODUCT_CATEGORY_BUSY on restore — the same lock as a save.
    restoreErrorBusy:
      "Категорії саме змінюються — спробуйте відновити ще раз за мить. Нічого не змінилося.",
    // Who deleted it has no name on record (or the account is gone): the API
    // keeps another employee's email to itself, so the row says who in
    // general rather than which address.
    deletedByUnnamed: "співробітник",
    // TASK-2535: the «Історія змін» column holding the expand toggle.
    historyColDetails: "Деталі",
    // TASK-2530: the kept selection is re-checked against the filter; what
    // left it (or was deleted) is dropped, and the bar says so once.
    selectionPruned: (count: number) =>
      `${countLabel(count, ["товар", "товари", "товарів"])} більше не ${pluralUk(count, ["підходить", "підходять", "підходять"])} під фільтр або ${pluralUk(count, ["видалений", "видалені", "видалені"])} — ${pluralUk(count, ["його", "їх", "їх"])} знято з вибору`,
    // TASK-2673: a stale 409 on the status toggle from the list (Rule 8d).
    rowStatusStale: "Товар щойно змінив інший співробітник — список оновлено",
  },

  // TASK-360: supplier-catalogue import.
  catalogImport: {
    heading: "Імпорт каталогу з файлу",
    intro:
      "Завантажте .xlsx від постачальника. Спершу покажемо, що саме зміниться, — " +
      "і нічого не запишемо, доки ви не підтвердите.",
    pickFile: "Обрати файл",
    fileInputLabel: "Файл каталогу .xlsx",
    uploading: "Розбираємо файл…",
    uploadFailed: "Не вдалося розібрати файл",
    duplicateWarning:
      "Такий самий файл уже імпортували раніше. Якщо він не змінювався, змін не буде.",

    // Summary tiles
    tileCreate: "створити",
    tileUpdate: "оновити",
    tileMissing: "приховати",
    tileUnchanged: "без змін",
    tileErrors: "рядків пропустимо",
    tileConflicts: "ручні правки під загрозою",

    // Reference data the import will create
    refCategories: "Категорії",
    refBrands: "Бренди",
    refDeviceBrands: "Марки пристроїв",
    refDeviceModels: "Моделі пристроїв",
    refAttributes: "Характеристики",
    refGroups: "Групи варіантів",
    // TASK-727: a «Текст» characteristic cannot be a filter (TASK-488) — the old
    // hint promised it could, without saying the type has to change first.
    refHint:
      "Створимо ті, яких ще немає. Колір одразу стає фільтром; решту характеристик " +
      "додаємо з типом «Текст» — такий тип не може бути фільтром. Щоб зробити " +
      "характеристику фільтром, відкрийте " +
      "«Категорії» → категорію → «Характеристики», змініть тип на «Вибір зі списку» " +
      "(і перелічіть значення) або «Так / Ні» та увімкніть «Використовувати як фільтр каталогу».",

    // Rows
    createsHint:
      "Кожен створимо прихованим і з нульовим залишком — у файлі залишків немає. " +
      "Опублікуєте самі, коли перевірите.",
    missingHint:
      "Ці товари приховаємо — не видалимо. Якщо постачальник поверне їх у файл, " +
      "вони знову зʼявляться.",
    rowNumber: (n: number) => `рядок ${n}`,
    conflictBadge: "змінено в адмінці",
    // The same action as before — it unticks every change that would overwrite
    // a hand edit — named by what it does for the operator (Д-ж3 §6).
    uncheckConflicts: "Зберегти всі ручні правки",
    showMore: "Показати ще",

    // Apply
    apply: "Застосувати",
    applying: "Записуємо…",
    applyFailed: "Не вдалося застосувати імпорт",
    cancelled: "Розбір відхилено",

    // Progress / result
    doneHeading: "Імпорт завершено",
    doneHint:
      "Нові товари лежать прихованими. Проставте залишки й опублікуйте те, що готове до продажу.",
    donePlannedNote:
      "Це цифри з плану файла на момент розбору. Якщо перед записом частину рядків зняли, записано менше.",
    failedHeading: "Імпорт зупинився",
    toStore: "До списку товарів",
    startOver: "Імпортувати інший файл",

    // History
    historyHeading: "Попередні імпорти",
    historyEmpty: "Імпортів ще не було.",
    status: {
      PARSED: "Очікує підтвердження",
      APPLYING: "Записується",
      APPLIED: "Застосовано",
      FAILED: "Помилка",
      CANCELLED: "Відхилено",
    } as Record<string, string>,
    loadError: "Не вдалося завантажити дані імпорту.",

    // Хвиля 198, CatalogImportProposal ІК1–ІК14 (TASK-1086).
    stepsAria: "Кроки імпорту",
    stepFile: "Файл",
    stepReview: "Перевірка",
    stepWrite: "Запис",
    dropTitle: "Перетягніть файл сюди",
    dropSubtitle: "або оберіть його на комп'ютері",
    dropHint:
      "Лише .xlsx у форматі постачальника. Фото з файлу не завантажуємо — їх додають у товарі.",
    dropRelease: "Відпустіть, щоб розібрати файл",
    dropReleaseHint:
      "Розбір займає до хвилини; нічого не запишемо без вашого підтвердження.",
    wrongType: "Це не .xlsx — оберіть файл у форматі постачальника.",
    // TASK-1984: the API's own refusals, said before the upload.
    emptyFile: "Файл порожній — оберіть інший.",
    fileTooLarge: (mb: number) =>
      `Файл більший за ${mb} МБ — розділіть його на кілька частин.`,
    parsedMeta: (date: string, email: string | null | undefined) =>
      email ? `розібрано ${date} · ${email}` : `розібрано ${date}`,
    noChangesBadge: "Без змін",
    noChanges: (date: string) =>
      `Цей самий файл уже імпортували ${date}. Змін немає — застосовувати нічого.`,
    openThatImport: "Відкрити той імпорт →",
    tabsAria: "Що зміниться",
    tabChanges: "Зміни",
    tabMissing: "Зникли з файлу",
    tabCreates: "Нові",
    tabWarnings: "Попередження",
    tabSkipped: "Пропущені рядки",
    tabReferences: "Довідники",
    changesHint:
      "Позначене — запишемо з файлу. Зніміть позначку, щоб лишити як є.",
    warningsHint:
      "Ці рядки запишемо, але з уточненнями. Перевірте, чи так і мало бути.",
    changesEmpty: "Файл не змінює жодного наявного товару.",
    missingEmpty: "Усі товари магазину є у файлі.",
    createsEmpty: "Нових товарів у файлі немає.",
    warningsEmpty: "Попереджень немає.",
    skippedEmpty: "Усі рядки файлу прочитано.",
    referencesEmpty: "Нових довідників не буде.",
    openProduct: "Відкрити товар →",
    colProduct: "Товар",
    colSku: "Артикул",
    colRow: "Рядок",
    pageRange: (from: number, to: number, total: number) =>
      `${from}–${to} із ${total.toLocaleString("uk-UA")}`,
    barPositions: (n: number) =>
      countLabel(n, ["позиція", "позиції", "позицій"]),
    barKeep: (n: number) =>
      `${countLabel(n, ["ручну правку", "ручні правки", "ручних правок"])} збережемо`,
    barSkip: (n: number) =>
      `${countLabel(n, ["рядок", "рядки", "рядків"])} пропустимо`,
    rejectButton: "Відхилити…",
    applyButton: (n: number) =>
      `Застосувати ${countLabel(n, ["зміну", "зміни", "змін"])}…`,
    applyTitle: (n: number) =>
      `Застосувати ${countLabel(n, ["зміну", "зміни", "змін"])}?`,
    applyCreates: (n: number) =>
      `${countLabel(n, ["новий товар", "нові товари", "нових товарів"])} — прихованими, із залишком 0`,
    applyUpdates: (n: number, kept: number) =>
      kept > 0
        ? `${countLabel(n, ["оновлення", "оновлення", "оновлень"])}; ${countLabel(kept, ["ручну правку", "ручні правки", "ручних правок"])} збережемо (знято позначку)`
        : countLabel(n, ["оновлення", "оновлення", "оновлень"]),
    applyMissing: (n: number) =>
      `${countLabel(n, ["товар", "товари", "товарів"])} приховаємо — не видалимо`,
    applyFootnote: (updates: number, missing: number) =>
      `На вітрині зміняться ціни, назви й інші поля ${countLabel(updates, ["товару", "товарів", "товарів"])} і зникнуть ${missing}. Нові з'являться лише після публікації.`,
    cancelTitle: (filename: string) => `Відхилити розбір ${filename}?`,
    cancelDescription:
      "Нічого не запишемо. Щоб імпортувати цей файл пізніше, його треба буде завантажити знову.",
    cancelAction: "Відхилити",
    progress: (done: number, total: number) =>
      `Записуємо ${done.toLocaleString("uk-UA")} з ${total.toLocaleString("uk-UA")}`,
    progressHint:
      "Запис іде на сервері: можна закрити сторінку й повернутися — прогрес збережеться.",
    doneCreated: "створено — приховані, залишок 0",
    doneUpdated: "оновлено",
    doneUpdatedKept: (kept: number) =>
      `оновлено (${countLabel(kept, ["ручну правку", "ручні правки", "ручних правок"])} збережено)`,
    doneHidden: "приховано — зникли з файлу",
    doneSkipped: "рядків пропущено",
    toNewProducts: (n: number) => `Нові товари (${n}) →`,
    failedDb:
      "Сервер на мить втратив зв'язок з базою даних. Спробуйте ще раз за кілька хвилин. Якщо повториться — передайте розробнику технічні деталі нижче.",
    failedGeneric:
      "Запис перервався на сервері. Спробуйте ще раз за кілька хвилин: у новому розборі лишиться лише те, що ще не записано. Якщо повториться — передайте розробнику технічні деталі нижче.",
    techDetails: "Технічні деталі",
    retry: "Спробувати ще раз",
    copyDetails: "Скопіювати деталі",
    detailsCopied: "Деталі скопійовано.",
    copyFailed:
      "Не вдалося скопіювати — браузер не дав доступу до буфера обміну.",
    historyLive: "оновлюється після кожної дії",
    colFile: "Файл",
    colStatus: "Статус",
    colWhen: "Коли",
    colWho: "Хто",
    colResult: "Результат",
    historyOpen: "Відкрити",
    historyItemForms: ["імпорт", "імпорти", "імпортів"] as const,
    resultToCreate: (n: number) => `${n.toLocaleString("uk-UA")} нових`,
    resultToUpdate: (n: number) => `${n.toLocaleString("uk-UA")} оновити`,
    resultToHide: (n: number) => `${n.toLocaleString("uk-UA")} приховати`,
    resultCreated: (n: number) => `${n.toLocaleString("uk-UA")} нових`,
    resultUpdated: (n: number) => `${n.toLocaleString("uk-UA")} оновлено`,
    resultHidden: (n: number) => `${n.toLocaleString("uk-UA")} приховано`,
    resultNothing: "нічого не записано",
    resultNoChanges: "змін немає",
    resultStopped: (done: number, total: number) =>
      `зупинився на ${done.toLocaleString("uk-UA")} з ${total.toLocaleString("uk-UA")}`,
    resultWriting: (done: number, total: number) =>
      `записано ${done.toLocaleString("uk-UA")} з ${total.toLocaleString("uk-UA")}`,
    // TASK-2626: rows whose write failed — named, not counted as written.
    resultFailed: (n: number) => `${n.toLocaleString("uk-UA")} не записано`,
    doneFailedHeading: (n: number) =>
      `Не записано ${countLabel(n, ["товар", "товари", "товарів"])}`,
    doneFailedHint:
      "Ці товари записано не повністю — частина змін могла зберегтися. Перевірте їх у каталозі, виправте причину й завантажте файл знову.",
  },

  // TASK-361: publication is its own action, separate from saving the fields.
  productPublish: {
    heading: "Публікація",
    draftBadge: "Приховано",
    liveBadge: "Показується",
    publish: "Показати на сайті",
    unpublish: "Приховати з сайту",
    readyHint: "Товар готовий до публікації.",
    blockersHint: "Щоб опублікувати товар, заповніть обов'язкові пункти:",
    advisoryNote:
      "Пункти без позначки «обов'язково» публікацію не блокують, але без них " +
      "картка товару виглядає порожньою для покупця.",
    requiredMark: "обов'язково",
    checks: {
      name: "Вказана назва",
      category: "Обрана категорія",
      price: "Ціна більша за 0",
      photo: "Є хоча б одне фото",
      description: "Заповнений опис",
      stock: "Залишок більший за 0",
      specs: "Заповнені характеристики",
      compat: "Вказана сумісність із пристроями",
    },
    toastPublished: "Товар опубліковано — він з'явився на вітрині",
    toastUnpublished: "Товар знято з публікації",
    toastFailed: "Не вдалося змінити статус публікації",
    // TASK-2573: the server is the one judge of readiness. Its blocker codes,
    // as short reasons — one mapping for the panel, the row «⋯» and the bulk bar.
    blockerReasons: {
      name: "немає назви",
      category: "не вибрано категорію",
      price: "ціна не більша за 0",
      photo: "немає фото",
    },
    notShown: (reasons: string) => `Товар не показано: ${reasons}`,
    stateLoadFailed:
      "Не вдалося перевірити готовність товару. Оновіть сторінку.",
    // TASK-2574: a hidden category (its own or an ancestor) keeps an active
    // product off the storefront — the panel names it instead of «Показується».
    hiddenByCategoryLive: "Приховано на сайті: категорія ",
    hiddenByCategoryDraft:
      "Навіть після публікації товару не буде на сайті: прихована категорія ",
    hiddenByCategoryTail: " прихована",
    hiddenByCategoryLinkAria: (name: string) =>
      `Відкрити категорію «${name}» для редагування`,
    // TASK-2673: a stale 409 on publish / unpublish from the edit page (Rule 8d).
    toastStale: "Товар щойно змінив інший співробітник — дані оновлено",
  },

  productForm: {
    name: "Назва",
    slug: "Адреса на сайті (slug)",
    slugPlaceholder: "Залиште порожнім для авто-генерації з назви",
    slugPreview: (slug: string) => `Буде згенеровано: ${slug}`,
    description: "Опис",
    descriptionPlaceholder:
      "Опишіть товар: для чого він, з чого зроблений, що в комплекті",
    price: "Ціна, ₴",
    compareAtPrice: "Стара ціна, ₴",
    sku: "Артикул (SKU)",
    category: "Категорія",
    categoryPlaceholder: "Оберіть категорію",
    loading: "Завантаження…",
    stock: "Вільно, шт",
    stockHint:
      "Скільки можна продати прямо зараз. Резерв — у замовленнях, що ще не відправлені: " +
      "його віднімаємо одразу при оформленні, а не при відправці.",
    // TASK-254: dynamic breakdown shown under the static hint in edit mode only.
    stockBreakdownHint: (physicalQty: number, reservedQty: number) =>
      `Резерв ${reservedQty} · на складі ${physicalQty}`,
    positionOrder: "Порядок позиції",
    group: "Група",
    groupNone: "Без групи",
    brand: "Бренд",
    brandNone: "Без бренду",
    attributes: "Атрибути",
    attributesHint:
      "Значення атрибутів позиції за назвами осей групи (напр. колір / синій).",
    attrKeyPlaceholder: "ключ (напр. color)",
    attrValuePlaceholder: "значення (напр. blue)",
    attrKeyAria: (i: number) => `Ключ атрибута ${i}`,
    attrValueAria: (i: number) => `Значення атрибута ${i}`,
    removeAttrAria: (i: number) => `Видалити атрибут ${i}`,
    addAttribute: "Додати атрибут",
    metaTitle: "SEO-заголовок (meta title)",
    metaTitlePlaceholder: "Залиште порожнім, щоб використати назву товару",
    metaTitleHint:
      "Заголовок сторінки товару для пошукових систем (Google) і соцмереж. Залиште порожнім — і він згенерується автоматично з назви товару.",
    metaDescription: "SEO-опис (meta description)",
    metaDescriptionPlaceholder: "Короткий опис товару для пошукових систем",
    metaDescriptionHint:
      "Короткий текст під заголовком у результатах пошуку. Залиште порожнім — і він згенерується автоматично з опису товару.",
    errors: {
      nameRequired: "Вкажіть назву",
      nameMax: "Назва має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      descriptionMax: "Опис має містити не більше 20000 символів",
      priceRequired: "Вкажіть ціну",
      // TASK-1984: parsed by the money helper — digits, up to 2 decimals.
      priceNumber:
        "Ціна — число до двох знаків після коми, напр. 499 або 499,90",
      pricePositive: "Ціна має бути більшою за 0",
      compareNumber:
        "Стара ціна — число до двох знаків після коми, напр. 599 або 599,90",
      comparePositive: "Стара ціна має бути більшою за 0",
      skuMax: "Артикул має містити не більше 50 символів",
      // TASK-1984: the API's 409 PRODUCT_SLUG_CONFLICT / PRODUCT_SKU_CONFLICT.
      slugTaken:
        "Ця адреса вже зайнята іншим товаром — вкажіть іншу або змініть назву.",
      skuTaken: "Цей артикул уже має інший товар — вкажіть інший.",
      stockInt: "Вільний залишок має бути цілим числом ≥ 0",
      categoryRequired: "Оберіть категорію",
      groupInvalid: "Оберіть коректну групу",
      brandInvalid: "Оберіть коректний бренд",
      positionInt: "Порядок позиції має бути цілим числом ≥ 0",
      // TASK-2704: the API's 409 STOCK_CHANGED — a sale or a return moved the
      // stock while the form was open; the form now judges the next save by it.
      stockChanged: (current: number) =>
        `Залишок змінився: зараз ${current} шт. (продаж або повернення). Перевірте й збережіть ще раз.`,
    },

    // Type-to-filter pickers (TASK-423). The category, group and brand selects
    // list the whole tree / table — a hundred-plus options a drop-down can only
    // be scrolled through — so they became comboboxes.
    comboboxPlaceholder: "Почніть вводити назву…",
    comboboxEmpty: "Нічого не знайдено",

    // ── Форма за макетом (хвиля 198, TASK-1050, ProductFormProposal Ф1–Ф5) ──
    sectionsNav: "Розділи форми товару",
    sectionMain: "Основне",
    sectionPrice: "Ціна і склад",
    sectionDescription: "Опис",
    sectionSpecs: "Характеристики",
    sectionPhotos: "Фото",
    sectionCompat: "Сумісність",
    sectionAddons: "Послуги",
    sectionSeo: "SEO і соцмережі",
    statusDirty: "є незбережені зміни",
    statusMissing: "не заповнено",
    statusDone: "заповнено",
    requiredMark: "обов'язкове поле",
    slugPrefix: "/products/",
    slugChange: "Змінити…",
    slugLockedHint:
      "Товар уже на сайті: зміна адреси зламає старі посилання, тому спершу спитаємо.",
    slugDialogTitle: "Змінити адресу товару?",
    // Not the artboard's «перестане відкриватися»: the API records a 301 from
    // the old slug (SlugRedirect, TASK-285), so old links still land here —
    // what really changes is the indexed address.
    slugDialogDescription: (oldSlug: string) =>
      `Товар уже на сайті. Адреса /products/${oldSlug} зміниться: у Google вона випаде з пошуку й проіндексується заново, а покупців зі старих посилань і закладок ми переадресуємо на нову.`,
    slugDialogLabel: "Нова адреса",
    slugDialogConfirm: "Змінити адресу",
    compareAtHint: (percent: number) =>
      `Закреслена на вітрині — знижка ${percent}%`,
    specsTemplateHint: (category: string) =>
      `Список — із шаблону категорії «${category}»`,
    seoSummaryMeta: (filled: boolean) =>
      filled
        ? "Заголовок і опис для Google заповнені"
        : "Заголовок і опис для Google — автоматично з назви й опису",
    seoSummaryOg: (set: boolean) =>
      set
        ? "картинка для соцмереж задана"
        : "картинка для соцмереж — автоматична",
    seoSummaryTags: (count: number) => `теги пошуку: ${count}`,
    saveFailed: (section: string, message: string) =>
      `Не вдалося зберегти «${section}»: ${message}`,
    savedPartly: (sections: string) =>
      `Решту вже збережено: ${sections}. Виправте розділ і натисніть «Зберегти» ще раз.`,
    saveFailedGeneric: "сервер не прийняв зміни",

    // ── ревʼю хвостів 185 U ──
    // 409 PRODUCT_CATEGORY_BUSY: a category delete held the tree lock longer
    // than a save may wait. Nothing was written; the same save can be repeated.
    errorCategoryBusy:
      "Категорії саме змінюються — спробуйте зберегти ще раз за мить. Нічого не змінилося.",
    // 400 PRODUCT_CATEGORY_GONE: the picked category was deleted meanwhile.
    errorCategoryGone:
      "Вибраної категорії вже немає — її щойно видалили. Виберіть іншу й збережіть ще раз. Нічого не змінилося.",
  },

  // --- Categories (TASK-115) --------------------------------------------------
  categories: {
    // Add-on template panel embedded in the category form (TASK-174).
    // Wave 198 (КТ5): it is a section of the one form now — its title is
    // `categoryForm.sectionAddons`, and the form's «Зберегти» saves it.
    addonTemplate: {
      hint:
        "Позначте послуги, які пропонуватимуться для ВСІХ товарів цієї категорії та її підкатегорій. " +
        "Якщо не позначити жодної, категорія успадкує послуги найближчої батьківської категорії.",
      inheritedFrom: (name: string) =>
        `Власного набору немає — зараз успадковується з «${name}». Позначте послуги нижче, щоб задати власний (він повністю замінить успадкований).`,
      noneAnywhere:
        "Ані ця категорія, ані її батьківські не пропонують додаткових послуг.",
      clearedNote:
        "Нічого не позначено — після збереження категорія повернеться до успадкування.",
      emptyCatalog:
        "У каталозі ще немає активних послуг. Спершу створіть їх у розділі «Додаткові послуги».",
      loadError: "Не вдалося завантажити послуги. Спробуйте ще раз.",
    },
    metaTitle: "Категорії — Адмін",
    metaTitleNew: "Створення категорії — Адмін",
    metaTitleEdit: "Редагування категорії — Адмін",
    heading: "Категорії",
    add: "Додати категорію",
    searchPlaceholder: "Назва категорії…",
    searchAria: "Пошук категорій",
    loadError: "Не вдалося завантажити категорії. Спробуйте ще раз.",
    emptyMatch: (q: string) => `Немає категорій за запитом «${q}».`,
    empty: "Категорій ще немає. Створіть свою першу категорію.",
    colName: "Назва",
    colSlug: "Slug",
    colProducts: "Товарів",
    // TASK-408: the column shows the SUBTREE total, because that is what the
    // storefront category page lists. The direct count is spelled out beside it —
    // without it a parent that files nothing of its own looks like a data error.
    colProductsHint:
      "Скільки товарів показує вітрина на сторінці категорії — разом з усіма підкатегоріями. " +
      "«Прямо» — скільки лежить безпосередньо в самій категорії.",
    productsDirect: (count: number) => `прямо ${count}`,
    colStatus: "Статус",
    root: "Коренева",
    back: "← Категорії",
    createHeading: "Створення категорії",
    editHeading: "Редагування категорії",
    createSubmit: "Створити категорію",
    loadOneError: "Не вдалося завантажити категорію. Спробуйте ще раз.",
    toastCreated: "Категорію створено",
    toastCreateFailed: "Не вдалося створити категорію",
    toastUpdated: "Категорію оновлено",
    // (No `toastUpdateFailed`: since wave 198 a failed save names the section
    // it stopped at — `saveStepFailed` below.)
    // --- Category tree (TASK-291) ---------------------------------------------
    // Labels for the treegrid screen: the persistent Undo control, the per-row
    // "Дії" menu (the WCAG 2.2 SC 2.5.7 non-dragging alternative), the
    // "Перемістити до…" dialog, and the blast-radius deactivate confirmation.
    tree: {
      label: "Дерево категорій",
      expandRow: (name: string) => `Розгорнути „${name}“`,
      collapseRow: (name: string) => `Згорнути „${name}“`,
      searchLockedHint:
        "Пошук активний — переміщення вимкнено. Очистіть пошук, щоб змінювати порядок.",
      undo: "Скасувати останнє переміщення",
      actionsLabel: (name: string) => `Дії: „${name}“`,
      moveUp: "Перемістити вгору",
      moveDown: "Перемістити вниз",
      indentUnder: (name: string) => `Зробити підкатегорією „${name}“`,
      indent: "Зробити підкатегорією",
      outdent: "Підняти на рівень вище",
      moveTo: "Перемістити до…",
      edit: "Редагувати",
      // Wave 198 (TASK-1052): the tree speaks of the SITE, not of a flag —
      // the badge says «Показується / Приховано», so the actions match it.
      activate: "Показувати на сайті",
      deactivate: "Приховати",
      // TASK-408: an ACTIVE category under a deactivated ancestor is invisible on
      // the storefront, but its own row says «Активна» — the status column can only
      // speak about one row. The badge says what the tree does, so nobody spends an
      // afternoon wondering why an active category has no page.
      hiddenByParent: "через батьківську",
      hiddenByParentHint: (name: string) =>
        `Сама категорія увімкнена, але на сайті не показується: приховано «${name}» вище по дереву.`,
      // Blast radius (§3.11): stated BEFORE the mutation fires, N computed from
      // the tree already in memory.
      deactivateConfirm: (name: string, count: number) =>
        `„${name}“ буде приховано разом із ${count} підкатегоріями`,
      // Bulk activate/deactivate (TASK-293). NO CASCADE: the selected rows change
      // status, their descendants keep theirs — but a hidden parent still hides its
      // whole branch from the storefront, so the confirmation says both.
      bulk: {
        colSelect: "Вибір",
        selectRow: (name: string) => `Вибрати „${name}“`,
        selectAll: "Вибрати всі видимі категорії",
        activate: (count: number) => `Показувати на сайті (${count})`,
        deactivate: (count: number) => `Приховати (${count})`,
        deactivateConfirm: (count: number) =>
          `Приховати вибрані категорії (${count})? Кожна з них зникне з сайту разом з усім, що під нею. Статус самих підкатегорій не зміниться.`,
        announce: {
          selected: (name: string, count: number) =>
            `Вибрано „${name}“. Усього вибрано: ${count}.`,
          deselected: (name: string, count: number) =>
            `Знято вибір із „${name}“. Усього вибрано: ${count}.`,
          cleared: "Вибір знято.",
          saving: (count: number) => `Зберігаю зміни для ${count} категорій…`,
          done: (count: number, isActive: boolean) =>
            isActive
              ? `Показуються на сайті категорій: ${count}.`
              : `Приховано категорій: ${count}.`,
          failed: "Не вдалося змінити статус. Спробуйте ще раз.",
        },
        // TASK-2539: «Скасувати останню масову дію» — puts each category back
        // to its OWN previous status, not to the opposite of the action.
        toastShown: (label: string) => `Показуються на сайті: ${label}.`,
        toastHidden: (label: string) =>
          `Приховано ${label}. Вони зникли з сайту разом з усім, що під ними.`,
        announceUndoAvailable: (count: number, undoLabel: string) =>
          `Готово, змінено категорій: ${count}. Щоб повернути, як було, скористайтеся кнопкою «${undoLabel}».`,
        announceUndoing: (count: number) => `Повернення ${count} категорій…`,
        announceUndone: (count: number) =>
          `Масову дію скасовано, повернуто категорій: ${count}`,
        announceUndoFailed:
          "Не вдалося скасувати масову дію повністю. Спробуйте ще раз.",
      },
      moveDialog: {
        title: (name: string) => `Перемістити „${name}“`,
        description:
          "Оберіть нову батьківську категорію та позицію серед її підкатегорій.",
        parentLabel: "Батьківська категорія",
        rootOption: "Коренева (без батьківської)",
        positionLabel: "Позиція",
        positionOption: (pos: number, size: number) => `${pos} з ${size}`,
        submit: "Перемістити",
        cancel: "Скасувати",
        loading: "Завантаження…",
      },

      // TASK-423: «Підняти на рівень вище» moves ONE level, so a level-3
      // category needed two trips through the menu to reach the root — and
      // nothing on screen said that a second trip was even possible. This is the
      // whole journey in one item; it runs the same outdent step repeatedly, so
      // it lands exactly where pressing «Підняти на рівень вище» twice would.
      makeRoot: "Зробити кореневою",

      // --- Wave 198, CategoriesProposal КТ1–КТ4 (TASK-1052) ------------------
      // The status badge says what the SITE does with the row (TASK-408 «через
      // батьківську» sits beside it), not what the database flag is called.
      statusShown: "Показується",
      statusHidden: "Приховано",
      expandAll: "Розгорнути все",
      collapseAll: "Згорнути все",
      // The always-visible bulk bar teaches what ticking a row is FOR.
      bulkIdleHint:
        "Виберіть категорії, щоб показати чи приховати кілька одразу. Перетягуйте за ⠿, щоб змінити порядок або вкласти.",
      bulkItemForms: ["категорію", "категорії", "категорій"],
      // The per-row blast-radius dialog's confirm button.
      hideConfirm: "Приховати",
      // 390 px: counts and status fold into one line under the name (КТ4).
      mobileCount: (count: number) => `${count} тов.`,
      // TASK-963: the toast that follows a move, carrying «Скасувати». The
      // persistent «Скасувати останнє переміщення» control stays as well.
      movedToast: {
        nested: (name: string, parent: string) =>
          `«${name}» вкладено в «${parent}».`,
        root: (name: string) => `«${name}» тепер коренева категорія.`,
        reordered: (name: string, pos: number, size: number) =>
          `«${name}» переміщено: позиція ${pos} з ${size}.`,
      },
    },
    // TASK-285: slug-rename guard on a publicly visible category.
    slugChangeConfirm: (oldSlug: string, newSlug: string) =>
      `Ви змінюєте адресу активної категорії з «${oldSlug}» на «${newSlug}». ` +
      `Стара адреса перестане працювати і випаде з результатів пошуку Google — ` +
      `але ми автоматично налаштуємо переадресацію зі старої адреси на нову. Продовжити?`,

    // --- Wave 198, CategoriesProposal КТ5 (TASK-1052): the edit page ---------
    // The slug guard is an AlertDialog now, not `window.confirm`.
    slugChangeConfirmTitle: "Змінити адресу категорії?",
    slugChangeConfirmAction: "Змінити адресу",
    // Header line: «30 товарів у 3 підкатегоріях · /categories/cases».
    headerProducts: (products: number, subcategories: number) =>
      subcategories > 0
        ? `${countLabel(products, ["товар", "товари", "товарів"])} у ${countLabel(subcategories, ["підкатегорії", "підкатегоріях", "підкатегоріях"])}`
        : countLabel(products, ["товар", "товари", "товарів"]),
    openOnSite: "Відкрити на сайті",
    // One «Зберегти» saves the sections in order and stops at the first that
    // fails — saying what DID save, so nobody re-enters it.
    saveStepFailed: (saved: string, failed: string) =>
      saved
        ? `Збережено: ${saved}. Не вдалося зберегти: ${failed} — спробуйте ще раз.`
        : `Не вдалося зберегти: ${failed} — спробуйте ще раз.`,

    // ── видалення (TASK-655) ──
    // CategoryDelete.dc.html ДН-2.1…2.12 (Д-н2). The dialog says, BEFORE the
    // click, what disappears, where the products go and that nothing comes back
    // — the numbers come from `deletionImpact` of `GET /admin/categories/:id`.
    delete: {
      action: "Видалити…",
      title: (name: string) => `Видалити категорію «${name}»?`,
      lead: "Категорія разом із підкатегоріями зникне з адмінки й сайту. Товари не видаляються — вони переїдуть туди, куди ви скажете. Відновити категорію не можна.",
      leadLeaf:
        "Категорія зникне з адмінки й сайту. Товари не видаляються — вони переїдуть туди, куди ви скажете. Відновити категорію не можна.",
      leadEmpty:
        "Порожню категорію буде прибрано з адмінки й сайту. Відновити її не можна.",
      // While `deletionImpact` is loading or failed: nothing is claimed yet.
      leadUnknown:
        "Категорія зникне з адмінки й сайту. Відновити її не можна. Товари не видаляються ніколи.",
      loading: "Рахуємо, що зачепить видалення…",
      loadError:
        "Не вдалося порахувати, що зачепить видалення. Без цих чисел видаляти не будемо — спробуйте ще раз.",
      goneError: "Цієї категорії вже немає — її видалив хтось інший.",
      retry: "Спробувати ще раз",
      modeLabel: "Куди перенести товари",
      modeExisting: "В існуючу категорію",
      modeNew: "Створити нову",
      modeNewLocked:
        "Створити нову категорію тут може лише той, хто має ще й право «Категорії» (редагування категорій). Виберіть існуючу або попросіть власника.",
      targetLabel: "Категорія, куди перенести товари",
      targetPlaceholder: "Виберіть категорію…",
      targetEmpty: "Такої категорії немає.",
      targetExcluded: (name: string, hasChildren: boolean) =>
        hasChildren
          ? `«${name}» та їхні підкатегорії тут не показуються: переносити товари в те, що видаляється, не можна.`
          : `«${name}» тут не показується: переносити товари в те, що видаляється, не можна.`,
      targetRequired: "Виберіть категорію, куди перенести товари.",
      newName: "Назва нової категорії",
      newNameHint: (slug: string) =>
        slug
          ? `Адреса: /categories/${slug} — з назви, як при звичайному створенні.`
          : "Адресу буде створено з назви, як при звичайному створенні.",
      newNameRequired: "Вкажіть назву нової категорії.",
      newNameNoLetters: "Назва має містити хоча б одну літеру чи цифру.",
      newNameTooLong: "Назва — не довше за 255 символів.",
      newParent: "Де розмістити",
      newParentRoot: "Корінь каталогу",
      newParentHint: (name: string) =>
        `Батьком не може бути «${name}» чи їхні підкатегорії.`,
      // How the target reads inside a sentence.
      targetExisting: (name: string) => `«${name}»`,
      targetNewRoot: (name: string) => `«${name}» (нова, у корені каталогу)`,
      targetNewUnder: (name: string, parent: string) =>
        `«${name}» (нова, у «${parent}»)`,
      consequences: "Що станеться",
      goneCount: (count: number) =>
        countLabel(count, ["категорія", "категорії", "категорій"]),
      goneText: (count: number, name: string, subcategories: number) =>
        subcategories > 0
          ? `${pluralUk(count, ["зникне", "зникнуть", "зникнуть"])} — «${name}» і ${countLabel(subcategories, ["підкатегорія", "підкатегорії", "підкатегорій"])}`
          : `${pluralUk(count, ["зникне", "зникнуть", "зникнуть"])} — «${name}»`,
      goneSubNames: (names: string, more: number) =>
        more > 0
          ? `${names} і ще ${more}. Відновити їх не можна.`
          : `${names}. Відновити їх не можна.`,
      goneSubOne: "Відновити її не можна.",
      goneSubEmpty: "Товарів і підкатегорій у ній немає — переносити нічого.",
      productsCount: (count: number) =>
        countLabel(count, ["товар", "товари", "товарів"]),
      productsText: (count: number, target: string) =>
        `${pluralUk(count, ["переїде", "переїдуть", "переїдуть"])} у ${target}`,
      productsSub:
        "Жоден товар не видаляється й не ховається: адреси, ціни, залишки — без змін.",
      // Soft-deleted products move too (invariant I1: a restored product must
      // not point at a tombstone), so the dialog says so rather than hiding it.
      productsDeletedToo: (count: number) =>
        `Також переїдуть видалені товари (${count}) — щоб їх можна було відновити.`,
      deletedOnlyCount: (count: number) =>
        countLabel(count, [
          "видалений товар",
          "видалені товари",
          "видалених товарів",
        ]),
      deletedOnlySub:
        "Їх немає в каталозі, але їх можна відновити — тому вони теж переїжджають.",
      carouselsCount: (count: number) =>
        `${countLabel(count, ["карусель", "каруселі", "каруселей"])} головної`,
      carouselsSub: (count: number) =>
        count === 1
          ? "Інакше вона лишилася б без товарів."
          : "Інакше вони лишилися б без товарів.",
      address: "Адреса",
      addressText: (slug: string) => `/categories/${slug} звільниться`,
      addressSub:
        "Старі посилання на неї відкриватимуть «Сторінку не знайдено».",
      addressSubEmpty: "Її можна одразу дати новій категорії.",
      templatesWarning: (target: string) =>
        `Після переїзду до товарів застосуються шаблони характеристик і додаткових послуг категорії ${target}. Власні значення товарів збережуться, але в картці товару може зʼявитися інший набір полів.`,
      confirmMove: (count: number) =>
        `Видалити й перенести ${countLabel(count, ["товар", "товари", "товарів"])}`,
      confirm: "Видалити",
      busy: "Видаляємо…",
      // The red box (ДН-2.8): one per error code the API really returns. Each
      // says that nothing changed — the operator's choice is kept as it was.
      errorTitle: "Не вдалося видалити.",
      errorInSubtree:
        "Вибрана категорія тепер усередині гілки, що видаляється, — дерево щойно змінилося. Виберіть іншу ціль. Нічого не змінилося.",
      errorTargetGone:
        "Вибраної категорії вже немає — її щойно видалили. Виберіть іншу ціль. Нічого не змінилося.",
      errorParentGone:
        "Категорії, у якій ви хотіли розмістити нову, вже немає. Виберіть інше місце. Нічого не змінилося.",
      errorSlugConflict: (slug: string) =>
        `Категорія з адресою /categories/${slug} уже існує. Дайте новій категорії іншу назву або виберіть існуючу. Нічого не змінилося.`,
      errorTreeStale:
        "Дерево категорій щойно змінилося — ми оновили дані в цьому вікні. Перевірте вибір і спробуйте ще раз. Нічого не змінилося.",
      errorForbidden:
        "Права «Видаляти категорії» у вас уже немає — попросіть власника. Нічого не змінилося.",
      errorForbiddenNew:
        "Створювати нову категорію ви не можете — потрібне ще й право «Категорії» (редагування категорій). Виберіть існуючу. Нічого не змінилося.",
      errorTargetRequired:
        "У категорії щойно зʼявилися товари, підкатегорії чи каруселі — їх треба кудись перенести. Виберіть, куди. Нічого не змінилося.",
      errorGeneric: "Спробуйте ще раз. Нічого не змінилося.",
      // No answer or a 5xx: the transaction may have committed before the
      // answer was lost — the one refusal that cannot promise «nothing changed».
      errorOutcomeUnknown:
        "Сервер не відповів, тож видалення могло й відбутися. Ми оновили дерево — перевірте його, перш ніж пробувати ще раз.",
      // ДН-2.11
      toastDone: (name: string) => `Категорію «${name}» видалено.`,
      toastMoved: (name: string, count: number, target: string) =>
        `Категорію «${name}» видалено. ${countLabel(count, ["товар", "товари", "товарів"])} тепер у «${target}».`,
      toastShowProducts: "Показати товари",
      // The tree read failed: there is nothing to pick from, and «Такої
      // категорії немає» under an empty list would be a lie.
      treeLoadError:
        "Не вдалося завантажити список категорій, тож вибрати, куди перенести товари, поки нема з чого.",
      // ДН-2.3: beside each target — active products in its whole subtree,
      // the same figure the «Товарів» column of the tree shows.
      targetOptionCount: (count: number) => `${count} тов.`,
      // ── ревʼю 185 U (TASK-1836) ──
      // Only soft-deleted products moved: they did move (I1), but the products
      // list does not show them, so no «Показати товари».
      toastMovedDeleted: (name: string, count: number, target: string) =>
        `Категорію «${name}» видалено. ${countLabel(count, ["видалений товар", "видалені товари", "видалених товарів"])} тепер у «${target}» — їх видно у виді «Видалені».`,
      // ── прихована ціль (TASK-1837) ──
      // Owner's decision 2026-10-06: a HIDDEN category may receive the
      // products, but the dialog warns — a product is on the site only while
      // its own category is shown — and the API wants explicit consent.
      targetOptionHidden: (count: number) => `прихована · ${count} тов.`,
      parentOptionHidden: "прихована",
      productsSubHidden:
        "Жоден товар не видаляється: адреси, ціни, залишки — без змін. Але в прихованій категорії на сайті їх не видно.",
      // TASK-1841: the carousels switched along show nothing either.
      hiddenTargetWarning: (name: string, count: number, carousels = 0) => {
        const lead =
          count > 0
            ? `«${name}» прихована: після переїзду ${countLabel(count, ["товар", "товари", "товарів"])} ${pluralUk(count, ["зникне", "зникнуть", "зникнуть"])} із сайту`
            : `«${name}» прихована: те, що переїде туди, не показуватиметься на сайті`;
        const tail =
          carousels > 0
            ? `, а ${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["нічого не показуватиме", "нічого не показуватимуть", "нічого не показуватимуть"])}`
            : "";
        return `${lead}${tail}, доки ви не покажете «${name}».`;
      },
      // TASK-2552: the storefront hides a product under ANY hidden ancestor
      // (`ancestorsActive`, TASK-1032) — the moved products are off the site too.
      newParentHiddenNote: (name: string) =>
        `«${name}» прихована — нова категорія не зʼявиться в меню сайту, а перенесені товари не буде видно на сайті, доки «${name}» не покажуть.`,
      errorTargetHidden: (name: string) =>
        `Категорію «${name}» або категорію над нею щойно приховали — товари, перенесені туди, зникнуть із сайту. Перевірте попередження й підтвердьте ще раз. Нічого не змінилося.`,
      // ── каруселі на ім'я (TASK-1776) ──
      // ДН-2.4: «1 карусель головної «Навушники тижня» перемкнеться на «X»».
      // `names` is what the row spells out (the first few); `count` is all of
      // them, so the rest reads «і ще N» and the verb agrees with the total.
      carouselsText: (count: number, names: string[], target: string) => {
        const quoted = names.map((n) => `«${n}»`);
        const more = count - quoted.length;
        const list =
          quoted.length === 0
            ? ""
            : more > 0
              ? `${quoted.join(", ")} і ще ${more} `
              : quoted.length > 1
                ? `${quoted.slice(0, -1).join(", ")} і ${quoted[quoted.length - 1]} `
                : `${quoted[0]} `;
        return `${list}${pluralUk(count, ["перемкнеться", "перемкнуться", "перемкнуться"])} на ${target}`;
      },
      // ── каруселі й тост прихованої цілі (TASK-1841) ──
      // A hidden category shows nothing in a carousel, so «інакше лишилася б
      // без товарів» would be a promise the switch does not keep.
      carouselsSubHidden: (count: number) =>
        count === 1
          ? "Але поки категорія прихована, карусель нічого не покаже."
          : "Але поки категорія прихована, каруселі нічого не покажуть.",
      // Appended to `toastMoved` after a move the operator agreed to.
      toastHiddenTail: (target: string, carousels: number) =>
        carousels > 0
          ? `На сайті їх не видно, а ${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["порожня", "порожні", "порожні"])}, доки ви не покажете «${target}».`
          : `На сайті їх не видно, доки ви не покажете «${target}».`,
      // No live product moved, but carousels now point at the hidden target.
      toastHiddenCarousels: (target: string, carousels: number) =>
        `${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["порожня", "порожні", "порожні"])}, доки ви не покажете «${target}».`,
      // ── ревʼю хвостів 185 U ──
      // Appended to `toastMoved` (which counts only the LIVE products, from
      // the answer's `movedLiveProducts`) when soft-deleted ones moved too.
      toastAlsoDeleted: (count: number) =>
        `Разом із ними — ${countLabel(count, ["видалений товар", "видалені товари", "видалених товарів"])}: їх видно у виді «Видалені».`,
      // The closed picker shows only the path; the badge keeps «прихована»
      // next to the choice itself, not only in the warning further down.
      targetSelectedHidden: "прихована",
      // ── ціль у прихованій гілці (TASK-2624) ──
      // The target is shown itself, but an ancestor is hidden — the storefront
      // hides the whole branch (`ancestorsActive`), so the products leave the
      // site all the same; the texts name the category that has to be shown.
      targetOptionUnderHidden: (count: number) =>
        `у прихованій · ${count} тов.`,
      targetSelectedUnderHidden: "у прихованій",
      hiddenAncestorWarning: (
        target: string,
        ancestor: string,
        count: number,
        carousels = 0,
      ) => {
        const lead =
          count > 0
            ? `«${target}» лежить у прихованій «${ancestor}»: після переїзду ${countLabel(count, ["товар", "товари", "товарів"])} ${pluralUk(count, ["зникне", "зникнуть", "зникнуть"])} із сайту`
            : `«${target}» лежить у прихованій «${ancestor}»: те, що переїде туди, не показуватиметься на сайті`;
        const tail =
          carousels > 0
            ? `, а ${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["нічого не показуватиме", "нічого не показуватимуть", "нічого не показуватимуть"])}`
            : "";
        return `${lead}${tail}, доки ви не покажете «${ancestor}».`;
      },
      // ── тост: товари поза сайтом через приховану категорію вище (TASK-2625) ──
      // Appended to `toastMoved` after a move into a target under a hidden
      // ancestor, or into a new category under a hidden parent / ancestor.
      toastHiddenAncestorTail: (ancestor: string, carousels: number) =>
        carousels > 0
          ? `«${ancestor}» прихована, тож на сайті їх не видно, а ${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["порожня", "порожні", "порожні"])}, доки ви не покажете її.`
          : `«${ancestor}» прихована, тож на сайті їх не видно, доки ви не покажете її.`,
      // No live product moved, but carousels now point into the hidden branch.
      toastHiddenAncestorCarousels: (ancestor: string, carousels: number) =>
        `«${ancestor}» прихована, тож ${countLabel(carousels, ["карусель", "каруселі", "каруселей"])} головної ${pluralUk(carousels, ["порожня", "порожні", "порожні"])}, доки ви не покажете її.`,
    },
    // ── лише перегляд: право видаляти без права «Категорії» (TASK-1781) ──
    // `categories:delete` reads the tree and the card (the API half of
    // TASK-655) but writes nothing else, so those screens show no control
    // whose only answer would be a 403 — and say so once, plainly.
    readOnly: {
      treeNotice:
        "Ви можете переглядати категорії й видаляти їх. Створювати, переміщати, показувати й приховувати категорії може працівник із правом «Категорії».",
      cardNotice:
        "Ви можете переглянути цю категорію й видалити її. Змінювати категорії може працівник із правом «Категорії».",
      open: "Відкрити",
      fieldName: "Назва",
      fieldAddress: "Адреса",
      fieldParent: "Батьківська категорія",
      fieldParentRoot: "— (корінь каталогу)",
      fieldDescription: "Опис",
      fieldMetaTitle: "Meta title",
      fieldMetaDescription: "Meta description",
      // /categories/new typed by hand without the right.
      createForbidden: "Створювати категорії ви не можете.",
      createForbiddenHint:
        "Це може працівник із правом «Категорії» — попросіть власника.",
    },
    // TASK-2673: the tree's status toggle — a stale 409 (Rule 8d) and any
    // other failure (it used to fail silently).
    toastStatusStale:
      "Категорію щойно змінив інший співробітник — список оновлено",
    toastStatusFailed: "Не вдалося змінити статус категорії",
  },

  categoryForm: {
    name: "Назва",
    slug: "Slug",
    slugPlaceholder: "Залиште порожнім для авто-генерації з назви",
    description: "Опис",
    image: "Зображення категорії",
    parent: "Батьківська категорія",
    rootOption: "Коренева (без батьківської)",
    loading: "Завантаження…",
    // TASK-291-K: no `sortOrder` label — the order field is gone from this form
    // (sibling order lives in the treegrid).
    // Wave 198 (КТ5): a Switch, worded as what it does on the site.
    active: "Показувати на сайті",
    metaTitle: "SEO-заголовок (meta title)",
    metaTitlePlaceholder: "Залиште порожнім, щоб використати назву",
    metaDescription: "SEO-опис (meta description)",
    metaDescriptionPlaceholder: "Короткий опис для пошукових систем",
    submit: "Зберегти категорію",
    errors: {
      nameRequired: "Вкажіть назву",
      nameMax: "Назва має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      descriptionMax: "Опис має містити не більше 2000 символів",
      // TASK-2477: only a legacy saved link can fail here — the field has no link box.
      imageUrl:
        "Це зображення не з медіатеки магазину — завантажте його ще раз або виберіть з медіатеки",
      parentInvalid: "Оберіть коректну категорію",
      // TASK-1984: the API's 409 CATEGORY_SLUG_CONFLICT, under the slug field.
      slugTaken:
        "Ця адреса вже зайнята іншою категорією — вкажіть іншу або змініть назву.",
    },
    // TASK-424: the image field accepts a FILE as well as a link. «Прибрати» is
    // deliberately not «Видалити» — it clears this form's field and nothing else.
    imageUpload: {
      alt: "Зображення категорії",
      empty: "Файл ще не завантажено.",
      upload: "Завантажити файл",
      replace: "Замінити файл",
      remove: "Прибрати",
      removeTitle: "Прибрати зображення категорії?",
      removeDescription:
        "Поле очиститься, і після збереження категорія буде без зображення. Сам файл залишиться у сховищі.",
      hint: "JPEG, PNG, WebP або GIF — до 20 МБ; великі зменшимо самі.",
      toastUploaded: "Зображення завантажено — не забудьте зберегти категорію",
      errorTooLarge:
        "Файл завеликий — максимум 20 МБ. Стисніть зображення і спробуйте ще раз.",
      errorUnsupportedType:
        "Непідтримуваний формат. Дозволені JPEG, PNG, WebP і GIF.",
      errorGeneric: "Не вдалося завантажити файл. Спробуйте ще раз.",
    },

    // --- Wave 198, CategoriesProposal КТ5 (TASK-1052, TASK-1117) ------------
    sectionsAria: "Розділи форми категорії",
    sectionMain: "Основне",
    sectionImage: "Зображення",
    sectionAttributes: "Характеристики",
    sectionAddons: "Додаткові послуги",
    sectionSeo: "SEO і соцмережі",
    // Read after a section's dot in the section index.
    sectionDirty: "є незбережені зміни",
    sectionError: "є помилка",
    // Under «Показувати на сайті»: what switching it off takes with it.
    hideConsequence: (subcategories: number, products: number) => {
      const goods = countLabel(products, ["товаром", "товарами", "товарами"]);
      if (subcategories === 0) {
        return `Вимкнення ховає з сайту категорію разом із її ${goods}.`;
      }
      if (subcategories === 1) {
        return `Вимкнення ховає й 1 підкатегорію разом із їхніми ${goods}.`;
      }
      return `Вимкнення ховає й усі ${countLabel(subcategories, ["підкатегорію", "підкатегорії", "підкатегорій"])} разом із їхніми ${goods}.`;
    },
    // No tree yet (a new category) — nothing to count.
    hideConsequenceGeneric:
      "Вимкнена категорія не показується на сайті — разом з усіма підкатегоріями та їхніми товарами.",
    // TASK-1117: `Category.keywords` has no consumer — no index, no search — so
    // the hint says so instead of promising search and AI assistants.
    keywords: "Теги категорії",
    keywordsHint:
      "Для вашого впорядкування. Пошук на сайті їх поки що не враховує — щоб товар знаходили за словом, додайте його в назву чи опис товару.",
    // The one line that stands in for the folded SEO section.
    seoSummary: (ownTitle: boolean, tags: number, ownOgImage: boolean) =>
      [
        ownTitle
          ? "Свій заголовок для Google"
          : "Заголовок для Google — з назви",
        tags > 0 ? countLabel(tags, ["тег", "теги", "тегів"]) : "без тегів",
        ownOgImage
          ? "своя картинка для соцмереж"
          : "картинка для соцмереж — автоматична",
      ].join(" · "),

    // --- TASK-1956: the category icon (CategoryIconPicker mockup) -----------
    // One block for the picker, its preview, the read-only view and the tree's
    // «Без іконки» badge/banner, so the vocabulary stays in one place.
    icon: {
      label: "Іконка",
      // Singular labels from the mockup's picker grid, by sprite key.
      labels: {
        cases: "Чохол",
        glass: "Захисне скло",
        chargers: "Зарядка",
        cables: "Кабель",
        "power-banks": "Павербанк",
        headphones: "Навушники",
        watches: "Годинник",
        speakers: "Колонка",
        holders: "Тримач",
        smartphones: "Смартфон",
        memory: "Карта пам’яті",
      },
      folder: "Загальна (папка)",
      placeholder: "Оберіть іконку",
      none: "Без іконки",
      gridAria: "Іконки категорій",
      searchPlaceholder: "Пошук: зарядка, charger, кабель…",
      searchPlaceholderShort: "Пошук",
      searchAria: "Пошук іконки",
      noResults: "Нічого не знайдено",
      used: "вже в іншій кореневій категорії",
      keysHint: "← → ↑ ↓ — перехід, Enter — обрати",
      sheetTitle: "Іконка категорії",
      choose: (label: string) => `Обрати «${label}»`,
      // Soft: the API does not require an icon; the folder stands in.
      rootHint:
        "Коренева категорія без іконки показується на сайті із загальною «папкою».",
      unknownKey: "Оберіть іконку зі списку",
      emptyConsequence: "На сайті показується загальна «папка»",
      previewTitle: "Як це виглядатиме на сайті",
      previewSub: "Оновлюється одразу, ще до збереження.",
      previewMenu: "Меню «Каталог»",
      previewTiles: "Плитки на головній",
      previewNewName: "Нова категорія",
      // The categories list (treegrid).
      missingRoots: (count: number) =>
        `${countLabel(count, ["коренева категорія", "кореневі категорії", "кореневих категорій"])} без іконки.`,
      missingRootsBody: "На сайті вони показуються із загальною «папкою».",
    },
  },

  // --- Devices: compatibility taxonomy (TASK-190) -----------------------------
  devices: {
    metaTitle: "Пристрої — Адмін",
    addBrand: "Додати бренд",
    addModel: "Додати модель",
    tabBrands: "Бренди пристроїв",
    tabModels: "Моделі",
    brandsLoadError: "Не вдалося завантажити бренди пристроїв.",
    modelsLoadError: "Не вдалося завантажити моделі пристроїв.",
    loadOneError: "Не вдалося завантажити запис. Спробуйте ще раз.",
    brandsEmpty: "Брендів пристроїв ще немає. Створіть перший.",
    modelsEmpty: "Моделей пристроїв ще немає. Створіть першу.",
    modelsSearchPlaceholder: "Пошук за назвою моделі…",
    modelsSearchAria: "Пошук моделей пристроїв",
    colBrand: "Бренд",
    colYear: "Рік",
    colModels: "Моделей",
    // TASK-295: no `colSort` — the order column is gone; order IS the row order.
    brandsGridLabel: "Бренди пристроїв — порядок",
    colStatus: "Статус",
    statusActive: "Показується",
    statusInactive: "Приховано",
    activate: "Показати на сайті",
    deactivate: "Приховати",
    backToModels: "← Пристрої · Моделі",
    createBrandHeading: "Новий бренд пристрою",
    createModelHeading: "Нова модель",
    editModelHeading: "Редагування моделі пристрою",
    toastBrandCreated: "Бренд пристрою створено",
    toastBrandCreateFailed: "Не вдалося створити бренд пристрою",
    toastBrandUpdated: "Бренд пристрою оновлено",
    toastBrandUpdateFailed: "Не вдалося оновити бренд пристрою",
    toastModelCreated: "Модель пристрою створено",
    toastModelCreateFailed: "Не вдалося створити модель пристрою",
    toastModelUpdated: "Модель пристрою оновлено",
    toastModelUpdateFailed: "Не вдалося оновити модель пристрою",
    toastStatusFailed: "Не вдалося змінити статус",

    // Model-list filters (TASK-423 / AD-DEV-04). The endpoint has accepted
    // `deviceBrandId` and `isActive` since TASK-190 — the table simply never
    // passed them, so the only way to see one brand's models was to search by a
    // name fragment and hope the brand name was part of it.
    allBrands: "Усі бренди",
    allStatuses: "Усі",
    // Wave 198, DevicesProposal ПР1–ПР12 (TASK-1082).
    sectionDescription:
      "Телефони, планшети й годинники, з якими сумісні товари. З них сайт будує вибір пристрою і сторінки «Чохли для iPhone 15 Pro».",
    sectionTabsAria: "Розділи пристроїв",
    viewShown: "Показуються",
    viewHidden: "Приховані",
    viewOnlyNotice: "Ви можете переглядати пристрої, але не змінювати.",
    reorderHint:
      "Порядок брендів = порядок у виборі пристрою на сайті. Перетягніть за ⠿ або візьміть рядок Пробілом і рухайте стрілками.",
    modelsLinkAria: (count: number, name: string) =>
      `${countLabel(count, ["модель", "моделі", "моделей"])} бренду «${name}» — відкрити моделі`,
    brandRowActionsAria: (name: string) => `Дії з брендом пристрою «${name}»`,
    brandDialogTitle: (name: string) => `Бренд пристрою «${name}»`,
    brandDialogModels: (count: number) => `Моделей: ${count}`,
    brandDialogGoModels: "Перейти до моделей →",
    notFound: "Такого запису немає — можливо, його видалили.",
    colModel: "Модель",
    colPages: "Сторінок на сайті",
    colPagesHint:
      "Скільки сторінок «Категорія для моделі» зараз відкривається на сайті. Сторінка є, поки в категорії є хоч один сумісний товар, що показується.",
    colPagesHintAria: "Що рахує колонка «Сторінок на сайті»",
    pagesCount: (count: number) =>
      countLabel(count, ["сторінка", "сторінки", "сторінок"]),
    noPages: "сторінок немає",
    summaryFound: "Знайдено",
    modelItemForms: ["модель", "моделі", "моделей"],
    sortNewest: "Новіші вище",
    viewDefault: "Усі моделі",
    modelRowActionsAria: (name: string) => `Дії з моделлю «${name}»`,
    rowCompatProducts: "Сумісні товари",
    rowOpenCatalog: "Каталог для цієї моделі на сайті",
    hideModelItem: "Приховати з сайту…",
    hideModelTitle: (name: string) => `Приховати «${name}» з сайту?`,
    hideModelBody: (pages: number) =>
      pages > 0
        ? `Модель зникне з вибору пристрою, а її сторінки сумісності на сайті (зараз — ${countLabel(pages, ["сторінка", "сторінки", "сторінок"])}) перестануть відкриватися. Сумісні товари лишаться в каталозі. Повернути можна будь-коли.`
        : "Модель зникне з вибору пристрою. Сумісні товари лишаться в каталозі. Повернути можна будь-коли.",
    // The page count did not load — say so rather than imply there are none.
    hideModelBodyUnknown:
      "Модель зникне з вибору пристрою, а її сторінки сумісності на сайті, якщо вони є, перестануть відкриватися — скільки їх, зараз не вдалося дізнатися. Сумісні товари лишаться в каталозі. Повернути можна будь-коли.",
    hideAction: "Приховати",
    filterBrand: "Бренд",
    filterBrandPlaceholder: "Назва бренду…",
    filterNothingFound: "Нічого не знайдено",
    filtersApply: "Показати",
    chipBrand: (name: string) => `Бренд: ${name}`,
    chipBrandUnknown: "невідомий",
    asideCompatProducts: "Сумісних товарів",
    asidePages: "Сторінок на сайті",
    // TASK-2673: a stale 409 on the status toggle from the list (Rule 8d).
    toastBrandStatusStale:
      "Бренд щойно змінив інший співробітник — список оновлено",
    toastModelStatusStale:
      "Модель щойно змінив інший співробітник — список оновлено",
  },

  deviceBrandForm: {
    name: "Назва",
    slug: "Адреса в посиланні (slug)",
    slugPlaceholder: "apple",
    // TASK-295: no `sortOrder` label — the order field is gone from this form
    // (brand order lives in the sortable brands grid).
    active: "Показувати на сайті",
    submit: "Зберегти",
    errors: {
      nameRequired: "Вкажіть назву",
      nameMax: "Назва має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      slugPattern:
        "Лише малі латинські літери, цифри й дефіси — напр. «apple».",
      // TASK-1984: the API's 409 DEVICE_BRAND_SLUG_CONFLICT.
      slugTaken:
        "Ця адреса вже зайнята іншим брендом пристроїв — вкажіть іншу або змініть назву.",
    },
    // Wave 198, DevicesProposal ПР6 — the form as a dialog (TASK-1082).
    slugHint: "Залиште порожнім — зробимо з назви.",
    activeHint: "Вимкніть — бренд зникне з вибору пристрою на сайті.",
    createSubmit: "Створити бренд",
  },

  deviceModelForm: {
    brand: "Бренд пристрою",
    loading: "Завантаження…",
    name: "Назва моделі",
    slug: "Адреса в посиланні (slug)",
    slugPlaceholder: "Залиште порожнім — зробимо з назви",
    series: "Серія",
    seriesPlaceholder: "Напр., iPhone 15",
    releaseYear: "Рік виходу",
    active: "Показувати на сайті",
    submit: "Зберегти",
    // TASK-490 — тексти сторінок сумісності «<Категорія> для <Модель>»
    // (/catalog/<категорія>/<модель>). Порожнє поле = згенерований шаблон, тож
    // підказки пояснюють саме це: писати треба лише там, де шаблон слабкий.
    seoHeading: "Сторінки сумісності на сайті",
    seoHint:
      "Сторінка «Категорія для моделі» відкривається сама, щойно в категорії є сумісний товар, що показується. Тексти нижче — одні для всіх категорій цієї моделі; порожнє поле — автоматичний текст.",
    metaTitle: "Заголовок для Google",
    metaTitlePlaceholder: "Порожнє — автоматичний заголовок",
    metaDescription: "Опис для Google",
    metaDescriptionPlaceholder: "Порожнє — автоматичний опис.",
    description: "Абзац на сторінці",
    descriptionPlaceholder: "Порожнє — автоматичний підзаголовок.",
    errors: {
      brandRequired:
        "Оберіть бренд — без нього модель не з'явиться у виборі пристрою.",
      nameRequired: "Вкажіть назву моделі.",
      nameMax: "Назва має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      seriesMax: "Серія має містити не більше 255 символів",
      yearInt: "Рік має бути коректним (1990–2100)",
      descriptionMax: "Опис має містити не більше 2000 символів",
      slugPattern:
        "Лише малі латинські літери, цифри й дефіси — напр. «iphone-15-pro».",
      // TASK-1984: the API's 409 DEVICE_MODEL_SLUG_CONFLICT.
      slugTaken:
        "Ця адреса вже зайнята іншою моделлю — вкажіть іншу або змініть назву.",
    },
    // Wave 198, DevicesProposal ПР7–ПР11 (TASK-1082).
    sectionMain: "Основне",
    brandSearchPlaceholder: "Назва бренду…",
    nothingFound: "Нічого не знайдено",
    seriesHint: "Групує моделі у виборі пристрою на сайті.",
    yearHint: "Новіші моделі стоять у списках вище.",
    slugHint: (slug: string) =>
      `Сторінки: /catalog/<категорія>/${slug}. Якщо змінити адресу, старі посилання переадресуємо.`,
    slugPreview: "Буде зроблено з назви.",
    pagesListAria: "Сторінки, що зараз відкриваються",
    pagesEmpty:
      "Сторінок ще немає: вони з'являться, коли до моделі прив'яжуть сумісні товари.",
    pageProducts: (count: number) =>
      countLabel(count, ["товар", "товари", "товарів"]),
    pageOpenAria: (title: string) => `${title} — відкрити на сайті`,
    pageTitle: (category: string, model: string) => `${category} для ${model}`,
    // The model's own title REPLACES the whole <title> on every category page
    // (`resolveSeo` tier 1) — the hint says so instead of promising a prefix.
    metaTitleHint:
      "Замінює заголовок на всіх сторінках сумісності цієї моделі.",
    metaDescriptionHint: "Порожнє — автоматичний опис.",
    descriptionHint: "Під заголовком сторінки, над товарами.",
    counter: (count: number, max: number) => `${count} / ${max}`,
    counterOver: "Довше, ніж Google показує",
    snippetTitle: (model: string) => `Категорія для ${model}`,
    activeHint:
      "Вимкніть — модель зникне з вибору пристрою, а її сторінки сумісності перестануть відкриватися. Самі товари лишаться в каталозі.",
    createSubmit: "Створити модель",
    errorSummary: (count: number) =>
      `Не вдалося зберегти — виправте ${countLabel(count, ["поле", "поля", "полів"])} нижче.`,
  },

  // Product-form device-compatibility multiselect + bulk action (TASK-190).
  productCompat: {
    title: "Сумісні пристрої",
    applyToGroup: "Застосувати до всіх позицій групи",
    applyToGroupHint:
      "Скопіювати цей набір сумісності на кожну позицію тієї ж групи.",
    // TASK-442 — на сторінці створення набір уже можна відмітити; він поїде на
    // сервер одразу після створення товару, окремої кнопки тут немає.
    stagedHint: "Збережеться разом із товаром.",
    toastSaved: "Сумісність оновлено",
    toastSaveFailed: "Не вдалося оновити сумісність",
    toastGroupApplied: (count: number) =>
      `Сумісність застосовано до ${count} позицій`,
    toastGroupFailed: "Не вдалося застосувати сумісність до групи",
    // TASK-726: the save button said the block's title («Сумісні пристрої»)
    // instead of the action — mirrors productSpecs.save.
    save: "Зберегти сумісність",
    // TASK-1955: пошук, бренди й «Лише вибрані» з хвилі 198 переїхали у
    // вибір за серіями (`seriesPicker`). Тут лишилось те, що стосується товару.
  },

  // --- Device series picker (TASK-1955, DeviceCompat artboards 1–2) ---------
  // Shared by the product form's compat section and the products list's bulk
  // «Сумісність…» dialog. Invented (not in the mockup): «Інші моделі», the series
  // checkbox aria «Уся серія …».
  seriesPicker: {
    lead: "Позначте серію — відмітяться всі її моделі; зніміть зайві всередині.",
    brandsAria: "Бренд пристрою",
    searchPlaceholder: "Пошук моделі…",
    searchAria: "Пошук моделі пристрою",
    loading: "Завантаження пристроїв…",
    empty: "Спершу створіть бренди та моделі пристроїв.",
    nothingFound: "Нічого не знайдено",
    otherModels: "Інші моделі",
    seriesAria: (series: string) => `Уся серія ${series}`,
    stateAll: "уся серія",
    stateSome: (selected: number, total: number) => `${selected} з ${total}`,
    stateNone: (total: number) =>
      countLabel(total, ["модель", "моделі", "моделей"]),
    summaryLead: (count: number) =>
      `Обрано ${countLabel(count, ["модель", "моделі", "моделей"])}:`,
    summaryWhole: (series: string, total: number) =>
      `${series} — уся серія (${total})`,
    clear: "Очистити",
    reminderTitle: (model: string) => `${model} не позначено`,
    // The mockup says «чохол»; products are not always cases.
    reminderBody: (series: string, selected: number, total: number) =>
      `У серії ${series} відмічено ${selected} з ${total}. Якщо товар справді не підходить (інший розмір) — все гаразд; це лише нагадування, не помилка.`,
  },

  // --- Bulk «Сумісність…» on the products list (TASK-1955, artboard 2) -------
  // Invented, for the owner to veto: «та ще N з іншою сумісністю», the keep-many,
  // remove, replace and no-change preview lines, and the replace confirmation.
  bulkCompat: {
    action: "Сумісність…",
    title: (count: number) =>
      `Сумісність для ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарів", "товарів"])}`,
    currentLead: "Зараз у вибраних:",
    currentNone: (count: number) => `${count} без сумісності`,
    currentGroup: (count: number, summary: string) => `${count} — ${summary}`,
    currentMore: (count: number) => `та ще ${count} з іншою сумісністю`,
    modeAria: "Що зробити з сумісністю",
    modeAdd: "Додати",
    modeAddHint: "до того, що вже є",
    modeRemove: "Прибрати",
    modeRemoveHint: "лише обрані моделі",
    modeReplace: "Замінити",
    // The mockup's «зтирається» is a typo.
    modeReplaceHint: "старе стирається",
    pickerAria: "Моделі пристроїв",
    wholeSeries: (series: string) => `уся серія ${series}`,
    previewChanged: (count: number) =>
      `Зміниться ${countLabel(count, ["товар", "товари", "товарів"])}:`,
    previewAdd: (models: number, summary: string) =>
      `+${countLabel(models, ["модель", "моделі", "моделей"])} (${summary}).`,
    previewRemove: (models: number, summary: string) =>
      `−${countLabel(models, ["модель", "моделі", "моделей"])} (${summary}).`,
    previewReplace: (summary: string) => `у всіх буде лише ${summary}.`,
    previewKeepOne: (summary: string) =>
      `У товару з ${summary} також залишиться ${summary}.`,
    previewKeepMany: (count: number) =>
      `У ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарів", "товарів"])} також залишиться наявна сумісність.`,
    previewUndoAdd:
      "Дію запишемо в журнал дій; відмінити — тією ж дією «Прибрати».",
    previewUndoRemove:
      "Дію запишемо в журнал дій; відмінити — тією ж дією «Додати».",
    previewReplaceNote:
      "Стару сумісність буде стерто; дію запишемо в журнал дій.",
    previewNothing: "Нічого не зміниться — вибрані товари вже мають саме це.",
    apply: (count: number) =>
      `Застосувати до ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарів", "товарів"])}`,
    replaceConfirm: (count: number) =>
      `Сумісність ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарів", "товарів"])} буде замінено. Попередній набір не зберігається.`,
    replaceConfirmLabel: "Замінити",
    announceSaving: (count: number) =>
      `Змінюємо сумісність: ${countLabel(count, ["товар", "товари", "товарів"])}…`,
    done: (count: number) =>
      count === 0
        ? "Сумісність не змінилася — у товарів уже було саме це"
        : `Сумісність змінено: ${countLabel(count, ["товар", "товари", "товарів"])}`,
    failed: "Не вдалося змінити сумісність",
    // TASK-2539: the bulk add / remove have no «Скасувати» either, so they ask
    // first too, with the product list under the question.
    addConfirm: (count: number) =>
      `Додати сумісність ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарам", "товарам"])}?`,
    addConfirmLabel: "Додати",
    removeConfirm: (count: number) =>
      `Прибрати сумісність у ${count.toLocaleString("uk-UA")} ${pluralUk(count, ["товару", "товарів", "товарів"])}?`,
    removeConfirmLabel: "Прибрати",
  },

  // --- Device model coverage page (TASK-1955, artboard 3) --------------------
  // Invented, for the owner to veto: «Покриття», «прихована», «Частка» (sr-only),
  // «Інших моделей у серії немає…», «Ще немає жодного…», «Перевірте, чи…», the
  // «Додати» aria-label and the counting note.
  deviceCoverage: {
    metaTitle: "Покриття моделі — Адмін",
    link: "Покриття",
    linkLong: "Покриття асортименту",
    subtitleSeries: (series: string) => `серія ${series}`,
    shown: "показана на сайті",
    hidden: "прихована",
    hubLink: (model: string) => `«Все для ${model}» на сайті`,
    addProducts: "Додати товари",
    statCompatible: "Сумісних товарів",
    statInStock: "В наявності",
    statHoles: "Категорій без товарів",
    statsNote: "Рахуємо товари, які видно на сайті.",
    matrixTitle: "Асортимент за категоріями",
    matrixLead:
      "Порівняно з іншими моделями серії — червоний нуль поруч із товарами в сусідів = дірка.",
    matrixLeadAlone: "Інших моделей у серії немає — порівнювати нема з чим.",
    matrixEmpty: "Ще немає жодного сумісного товару.",
    columnCategory: "Категорія",
    columnShare: "Частка",
    holeTitle: (category: string) => `${category} — 0`,
    holeFirst: (model: string, count: number) =>
      `У ${model} цих товарів ${count}`,
    holeNext: (model: string, count: number) => `у ${model} — ${count}`,
    holeHint: (model: string) =>
      `Перевірте, чи щось із них не підходить і ${model} — і додайте.`,
    holeAction: "Переглянути товари",
    suspectsTitle: "Можливо, забули позначити",
    suspectsLead: (model: string) =>
      `В назві є «${model}», але сумісності з ним немає.`,
    suspectAdd: "Додати",
    suspectAddAria: (model: string, product: string) =>
      `Додати ${model} до «${product}»`,
  },

  // --- Product structured-spec values editor (TASK-191) -----------------------
  productSpecs: {
    heading: "Характеристики",
    description:
      "Значення характеристик для цього товару. Список формується з шаблонів категорії та її батьків.",
    empty:
      "Для категорії цього товару ще не задано жодного шаблону характеристик.",
    noCategory: "Спочатку оберіть категорію товару.",
    loadError: "Не вдалося завантажити характеристики.",
    save: "Зберегти характеристики",
    saving: "Збереження…",
    // TASK-442 — те саме поле на сторінці створення: окремої кнопки немає,
    // значення поїдуть на сервер одразу після створення товару.
    stagedHint: "Збережеться разом із товаром.",
    selectPlaceholder: "— не вибрано —",
    toastSaved: "Характеристики збережено",
    toastError: "Не вдалося зберегти характеристики.",
    // Хвиля 198 (TASK-1050): так/ні — сегментами замість галочки, що писала «false».
    booleanYes: "Так",
    booleanNo: "Ні",
    booleanUnset: "Не вказано",
  },

  // --- Structured-spec templates (TASK-191) -----------------------------------
  attributeDefinitions: {
    heading: "Характеристики",
    description:
      "Шаблон характеристик для товарів цієї категорії; підкатегорії його успадковують.",
    add: "Додати характеристику",
    empty: "Ще немає характеристик для цієї категорії.",
    edit: "Редагувати",
    remove: "Видалити",
    moveUp: "Вгору",
    moveDown: "Вниз",
    saving: "Збереження…",
    loadError: "Не вдалося завантажити характеристики.",
    confirmRemove:
      "Видалити цю характеристику разом з усіма значеннями товарів?",
    filterableBadge: "у фільтрах",
    // form
    key: "Ключ (лат.)",
    keyPlaceholder: "material",
    label: "Назва",
    labelPlaceholder: "Матеріал",
    type: "Тип",
    unit: "Одиниця (необовʼязково)",
    unitPlaceholder: "Вт, мм…",
    options: "Значення (кожне з нового рядка)",
    optionsPlaceholder: "Силікон\nШкіра",
    isFilterable: "Використовувати як фільтр каталогу",
    // TASK-488 / рішення B-10: фасет — це «Так/Ні» або «Вибір зі списку».
    // Вільний текст і числа дають стільки значень фільтра, скільки товарів.
    isFilterableHint:
      "Доступно для типів «Так / Ні» та «Вибір зі списку»: у фільтрі мають бути готові значення, а не вільний текст",
    submitCreate: "Додати",
    submitUpdate: "Зберегти",
    cancel: "Скасувати",
    createTitle: "Нова характеристика",
    editTitle: "Редагування характеристики",
    typeText: "Текст",
    typeNumber: "Число",
    typeBoolean: "Так / Ні",
    typeSelect: "Вибір зі списку",
    toastCreated: "Характеристику додано",
    toastUpdated: "Характеристику оновлено",
    toastRemoved: "Характеристику видалено",
    toastReordered: "Порядок оновлено",
    toastReorderStale:
      "Список характеристик щойно змінив інший співробітник — список оновлено, повторіть переміщення",
    toastError: "Не вдалося зберегти. Спробуйте ще раз.",
    errors: {
      keyRequired: "Вкажіть ключ",
      keyPattern: "Лише латиниця, цифри та дефіси; починайте з літери",
      keyMax: "Ключ має містити не більше 60 символів",
      labelRequired: "Вкажіть назву",
      labelMax: "Назва має містити не більше 120 символів",
      unitMax: "Одиниця має містити не більше 20 символів",
      optionsRequired:
        "Додайте хоча б одне значення для типу «Вибір зі списку»",
      filterableType:
        "Фільтром каталогу може бути лише «Так / Ні» або «Вибір зі списку»",
      // TASK-514 — «,» і «;» розділяють значення у фільтрі каталогу (?specs=).
      optionSeparator: (option: string) =>
        `«${option}»: кома й крапка з комою в значенні недопустимі — вони розділяють значення у фільтрі каталогу. Напишіть, напр., «Силікон — мʼякий» або «Силікон (мʼякий)»`,
    },
    // TASK-707 — стеля фасетів: вітрина показує не більше `limit` фільтрів на
    // категорію; зайві (за порядком у списку) не показуються, крім активного.
    facetCeilingTitle: (limit: number) =>
      `Вітрина показує не більше ${limit} фільтрів у категорії`,
    facetCeilingCategory: (name: string, count: number, hidden: string[]) =>
      `«${name}»: ${count} фільтрів — можуть не показатися: ${hidden.join(", ")}`,
    facetCeilingHint:
      "Зніміть позначку «Використовувати як фільтр» з менш важливих характеристик або підніміть важливіші вище — показуються перші за порядком.",
    facetCeilingLoadError: "Не вдалося перевірити кількість фільтрів.",

    // --- Wave 198, CategoriesProposal КТ5 (TASK-1052) ----------------------
    // The type in the operator's words, with what it means for the filters.
    typeTextLine: "Текст · не може бути фільтром",
    typeNumberLine: "Число · не може бути фільтром",
    optionForms: ["варіант", "варіанти", "варіантів"],
    // «Вітрина показує у фільтрах не більше 6 — зараз 4 з 6.» The count is the
    // category's EFFECTIVE facets (own + inherited), the same rule the
    // storefront applies.
    facetNowLead: (limit: number) =>
      `Вітрина показує у фільтрах не більше ${limit} — `,
    facetNow: (count: number, limit: number) => `зараз ${count} з ${limit}`,
    rowActionsAria: (label: string) => `Дії: «${label}»`,
    removeMenu: "Видалити…",
    removeTitle: (label: string) => `Видалити «${label}»?`,
  },

  // --- Discounts / promo codes (TASK-079) -------------------------------------
  discounts: {
    metaTitle: "Промокоди — Адмін",
    metaTitleNew: "Створення промокоду — Адмін",
    metaTitleEdit: "Редагування промокоду — Адмін",
    heading: "Промокоди",
    add: "Додати промокод",
    searchPlaceholder: "Код…",
    searchAria: "Пошук промокодів",
    loadError: "Не вдалося завантажити промокоди. Спробуйте ще раз.",
    loadOneError: "Не вдалося завантажити промокод. Спробуйте ще раз.",
    empty: "Промокодів ще немає. Створіть свій перший промокод.",
    colCode: "Код",
    colValue: "Знижка",
    colRedeemed: "Використано",
    colStatus: "Статус",
    redeemedOf: (used: number, max: number | null) =>
      max === null ? `${used}` : `${used} / ${max}`,
    back: "← Промокоди",
    createHeading: "Створення промокоду",
    editHeading: "Редагування промокоду",
    createSubmit: "Створити промокод",
    toastCreated: "Промокод створено",
    toastCreateFailed: "Не вдалося створити промокод",
    toastUpdated: "Промокод оновлено",
    toastUpdateFailed: "Не вдалося оновити промокод",
    toastDeactivated: "Промокод вимкнено",
    toastDeactivateFailed: "Не вдалося вимкнути промокод",
    // Хвиля 198, DiscountsProposal ПК1–ПК8 (TASK-1085). The hint under the
    // heading is owner-confirmed (2026-10-01): a guest cannot apply a code.
    description:
      "Коди, які покупець вводить у кошику. Застосувати промокод може лише зареєстрований покупець — гість застосувати його не зможе.",
    readOnlyNotice: "Ви можете переглядати промокоди, але не змінювати.",
    // Quick views. Only what the API filters by (`isActive`); «Діють ·
    // Заплановані · Закінчились» need a date-aware state filter (TASK-1085 tail).
    viewAll: "Усі",
    viewDisabled: "Вимкнені",
    colConditions: "Умови",
    colPeriod: "Період",
    onPromoPage: "На сторінці «Акції»",
    value: (amount: string) => `−${amount}`,
    condMinSpend: (amount: string) => `від ${amount}`,
    condPerUser: (n: number) =>
      `${countLabel(n, ["раз", "рази", "разів"])} на клієнта`,
    condNone: "без умов",
    periodNone: "без строку",
    periodFrom: (date: string) => `з ${date}`,
    periodUntil: (date: string) => `до ${date}`,
    periodRange: (from: string, to: string) => `${from} – ${to}`,
    // The status badge says the date — an expired code no longer looks active.
    statusLive: "Діє",
    statusScheduled: (date: string) => `Заплановано з ${date}`,
    statusExpired: (date: string) => `Закінчився ${date}`,
    statusExhausted: "Ліміт вичерпано",
    statusDisabled: "Вимкнено",
    usedCard: (used: string) => `використано ${used}`,
    rowEdit: "Редагувати",
    rowCopyCode: "Копіювати код",
    rowDuplicate: "Дублювати",
    rowDisable: "Вимкнути…",
    rowEnable: "Увімкнути",
    copyCodeAria: (code: string) => `Копіювати код ${code}`,
    codeCopied: (code: string) => `Код ${code} скопійовано.`,
    copyFailed:
      "Не вдалося скопіювати — браузер не дав доступу до буфера обміну.",
    disableTitle: (code: string) => `Вимкнути промокод ${code}?`,
    disableDescription:
      "Код перестане застосовуватися в кошику й зникне зі сторінки «Акції». Покупці, які вже додали його в кошик, побачать, що він більше не діє. Оформлені замовлення зі знижкою не зміняться. Увімкнути знову можна будь-коли.",
    disableConfirm: "Вимкнути",
    toastActivated: "Промокод увімкнено",
    toastActivateFailed: "Не вдалося увімкнути промокод",
    summaryFound: "Знайдено",
    itemForms: ["промокод", "промокоди", "промокодів"] as const,
    sortCreatedDesc: "спершу нові",
    sortCreatedAsc: "спершу старі",
    sortCodeAsc: "код, А–Я",
    sortCodeDesc: "код, Я–А",
    sortRedeemedDesc: "використано, більше зверху",
    sortRedeemedAsc: "використано, менше зверху",
    sortExpiresDesc: "кінець періоду, пізніші зверху",
    sortExpiresAsc: "кінець періоду, раніші зверху",
    sortPeriodHint: "Сортує за датою «Діє до».",
    // «Дублювати»: the copy opens as a new draft; the code must be new.
    duplicateNotice: (code: string) =>
      `Копія промокоду ${code}: умови й період перенесено, код придумайте новий. Копія вимкнена — увімкніть її, коли перевірите період.`,
    statsUsed: "Використано",
    statsTimes: (n: number) => countLabel(n, ["раз", "рази", "разів"]),
    // TASK-2537: «Увімкнути» from the list refused as stale (409 STALE_WRITE).
    toastActivateStale:
      "Знижку щойно змінив інший співробітник — список оновлено",
  },

  discountForm: {
    code: "Код",
    codePlaceholder: "SUMMER10",
    type: "Тип знижки",
    typePercent: "Відсоток",
    typeFixed: "Сума в ₴",
    value: "Розмір знижки",
    minSpend: "Мінімальна сума замовлення",
    maxRedemptions: "Скільки разів загалом",
    perUserLimit: "Разів на одного клієнта",
    startsAt: "Діє з",
    expiresAt: "Діє до (включно)",
    active: "Увімкнено",
    // TASK-731 (рішення B-11): a new code is private until published here.
    showOnPromoPage: "Показувати на сторінці «Акції»",
    showOnPromoPageHint:
      "Код з'явиться в блоці «Промокоди тижня» на /promo. Вимкніть для персональних кодів (VIP, розсилка).",
    submit: "Зберегти промокод",
    errors: {
      codeRequired: "Вкажіть код",
      codeMax: "Код має містити не більше 64 символів",
      valueRequired: "Вкажіть значення",
      valuePositive: "Знижка має бути більшою за 0.",
      percentRange: "Відсоток має бути в межах 1–100",
      minSpendInvalid: "Вкажіть невід'ємне число",
      intInvalid: "Вкажіть ціле число більше 0",
      dateOrder: "«Діє до» має бути не раніше за «Діє з».",
      // TASK-796: mirrors the API's `maxDecimalPlaces: 2` on money fields.
      decimalsMax: "Не більше двох знаків після коми",
      // DiscountsProposal ПК4: a cap of 0 is not «no cap» — say what it means.
      capZero: "0 означає «нікому». Залиште порожнім, якщо ліміту немає.",
      // TASK-1984: `parseKop` refused it (Infinity, 1e3, above 21 474 836,47).
      amountInvalid: "Вкажіть суму, наприклад 150 або 99,50",
      // TASK-1984: the API's 400 DISCOUNT_CODE_TAKEN, under the code field.
      codeTaken: "Такий код уже є в іншого промокоду. Оберіть інший.",
    },
    // TASK-795: the window is a pair of KYIV calendar days, inclusive.
    datesHint:
      "За київським часом: з 00:00 першого дня до 23:59 останнього. Порожнє — без обмеження.",
    // Хвиля 198, DiscountsProposal ПК3–ПК5 (TASK-1085).
    sectionCode: "Код і знижка",
    sectionConditions: "Умови",
    sectionPeriod: "Період",
    sectionVisibility: "Видимість",
    guestNoticeBefore: "Промокод може застосувати лише ",
    guestNoticeStrong: "зареєстрований",
    guestNoticeAfter:
      " покупець. Гість, який введе код у кошику, застосувати його не зможе, доки не увійде.",
    codeHint:
      "Латиниця й цифри, без пробілів. Покупець вводить без урахування регістру.",
    codeLockedHint:
      "Код не змінюється після створення — так старі розсилки й банери не зламаються.",
    generate: "Згенерувати",
    unitPercent: "%",
    unitCurrency: "₴",
    minSpendPlaceholder: "без мінімуму",
    minSpendHint: "Порожнє — будь-яка сума.",
    noLimitPlaceholder: "без ліміту",
    maxRedemptionsHint: "Порожнє — без ліміту.",
    perUserLimitHint: "Напр. 1 — кожен може використати лише раз.",
    activeHint:
      "Вимкніть — код перестане застосовуватися в кошику, навіть якщо період ще триває.",
    previewTitle: "Як побачить покупець",
    previewCode: "Промокод",
    previewMinSpend: (amount: string) => `Діє для замовлень від ${amount}`,
    previewFrom: (date: string) => `Діє з ${date}`,
    previewUntil: (date: string) => `Діє до ${date}`,
    previewRange: (from: string, to: string) => `Діє з ${from} до ${to}`,
    errorSummary: (n: number) =>
      `Не вдалося зберегти — виправте ${countLabel(n, ["поле", "поля", "полів"])} нижче.`,
  },

  // --- Static pages (TASK-153) ------------------------------------------------
  pages: {
    metaTitle: "Сторінки — Адмін",
    metaTitleNew: "Створення сторінки — Адмін",
    metaTitleEdit: "Редагування сторінки — Адмін",
    heading: "Службові сторінки",
    add: "Додати сторінку",
    loadError: "Не вдалося завантажити сторінки. Спробуйте ще раз.",
    empty: "Сторінок ще немає. Створіть свою першу сторінку.",
    colTitle: "Заголовок",
    colStatus: "Статус",
    statusPublished: "Опубліковано",
    statusDraft: "Чернетка",
    // TASK-430: this table read `isActive` — a MIRROR of `status == PUBLISHED` —
    // so a page scheduled for Friday was badged «Чернетка», indistinguishable from
    // one somebody forgot. The status is the source of truth; `isActive` still
    // drives the publish/unpublish button, which is what it is for.
    statusScheduled: "Заплановано",
    statusScheduledOn: (date: string) => `Заплановано на ${date}`,
    publish: "Опублікувати",
    unpublish: "Зняти з публікації",
    back: "← Службові сторінки",
    createHeading: "Нова сторінка",
    editHeading: "Редагування сторінки",
    createSubmit: "Створити сторінку",
    loadOneError: "Не вдалося завантажити сторінку. Спробуйте ще раз.",
    toastCreated: "Сторінку створено",
    toastCreateFailed: "Не вдалося створити сторінку",
    toastUpdated: "Сторінку оновлено",
    toastUpdateFailed: "Не вдалося оновити сторінку",
    toastPublished: "Сторінку опубліковано",
    toastUnpublished: "Сторінку знято з публікації",
    toastStatusFailed: "Не вдалося змінити статус сторінки",
    toastDeleted: "Сторінку видалено",
    toastDeleteFailed: "Не вдалося видалити сторінку",

    // TASK-428: the list became a drag-reorderable grid — the hand-typed «Порядок»
    // column and its form field are gone, so the grid needs its own accessible name.
    gridLabel: "Службові сторінки — порядок",
    // TASK-1990 — a hub renders only its own kind, so the order is changed
    // INSIDE a kind view («Юридичні» / «Довідкові»); the slice is written back
    // into the one global order. «Усі» mixes hubs and «Хаби» has no order.
    reorderHintLegal:
      "Порядок рядків тут = порядок документів у розділі «Правова інформація» (/legal). Перетягніть рядок за значок ліворуч або скористайтеся клавіатурою.",
    reorderHintInfo:
      "Порядок рядків тут = порядок сторінок у розділі «Довідка» (/info). Перетягніть рядок за значок ліворуч або скористайтеся клавіатурою.",
    allLockedHint:
      "Порядок змінюється всередині хабу — оберіть вкладку «Юридичні» чи «Довідкові». Тут разом показано сторінки різних розділів, і їхній спільний порядок на сайті ніде не видно.",
    hubLockedHint:
      "Хаби не мають порядку: кожен — заголовок і опис свого розділу. Порядок сторінок змінюється на вкладках «Юридичні» чи «Довідкові».",
    // TASK-435 — one screen, three kinds of row. The tabs write `?kind=`.
    colKind: "Вид",
    kindLegal: "Юридична",
    kindInfo: "Довідкова",
    kindHub: "Хаб",
    tabAll: "Усі",
    tabLegal: "Юридичні",
    tabInfo: "Довідкові",
    tabHub: "Хаби",
    emptyKind: "Сторінок цього виду ще немає.",
    // TASK-566 — a slug is unique within its kind; name the tab that holds the owner.
    toastSlugTaken: (kindLabel: string) =>
      `Сторінка з такою адресою вже є серед сторінок виду «${kindLabel}». ` +
      "Змініть slug або відредагуйте наявну сторінку.",
    // TASK-565 — the storefront /info renders these rows inline by their exact
    // slug; renaming or unpublishing one changes /info.
    inlinedOnInfoHint:
      "Текст цієї сторінки показується прямо на сторінці /info вітрини. Не змінюйте slug і не знімайте з публікації — інакше відповідний блок /info зникне або покаже запасний текст.",
    // TASK-562 — status filter (`?status=`), local like the kind tabs; it hides
    // rows of the hub being ordered, so it locks reordering (TASK-1990).
    statusLockedHint:
      "Поки увімкнено фільтр за статусом, порядок змінювати не можна: тут видно лише частину сторінок розділу. Зніміть фільтр.",

    // Wave 198 (PagesProposal СР1–СР12, TASK-1069): the list became a registry —
    // views with counters, «На сайті», «⋯», the filter sheet, AlertDialogs.
    // SF-CNT-26 — one line saying where each kind lives on the storefront.
    kindNoteAll:
      "Юридичні — документи на /legal/…, довідкові — сторінки на /info/… (частина з них вбудована прямо в /info), хаби — заголовок і опис для пошуковиків розділів, які на сайті вже є.",
    kindNoteHub:
      "Хаб — не окрема сторінка, а заголовок і опис для пошуковиків розділу, який на сайті вже є. Тут їх 7 — по одному на кожен такий розділ; нових хабів не буває, лише редагування.",
    searchPlaceholder: "Назва або адреса сторінки…",
    searchLabel: "Пошук сторінок",
    colSite: "На сайті",
    // The caption under the address: what the row DOES on the storefront
    // (TASK-565 — visible, no longer a tooltip).
    siteInlined: "блоком на сторінці /info — адресу не міняти",
    siteHub: "заголовок і опис для пошуковиків",
    siteDraft: "не опублікована — на сайті ще немає",
    siteScheduled: (date: string, time: string) =>
      `з’явиться на сайті ${date} о ${time}`,
    openPathAria: (path: string) => `Відкрити ${path} на сайті (нова вкладка)`,
    rowActionsAria: (title: string) => `Дії зі сторінкою «${title}»`,
    openOnSite: "Відкрити на сайті",
    publishNow: "Опублікувати зараз",
    deleteItem: "Видалити…",
    // TASK-812 — AlertDialog instead of window.confirm. TASK-285: the published
    // variant warns the address may still be in Google and becomes a 404.
    deleteTitle: (title: string) => `Видалити сторінку «${title}»?`,
    deleteBody: (isPublished: boolean) =>
      "Цю дію не можна скасувати." +
      (isPublished
        ? " Сторінка опублікована і може бути в пошуковому індексі Google — після видалення адреса поверне помилку 404 без переадресації."
        : ""),
    deleteAction: "Видалити сторінку",
    slugChangeTitle: "Змінити адресу сторінки?",
    slugChangeBody: (oldPath: string, newPath: string) =>
      `Адреса «${oldPath}» зміниться на «${newPath}». Стара адреса перестане працювати й випаде з результатів пошуку Google.`,
    slugChangeRedirect:
      "Ми автоматично налаштуємо переадресацію зі старої адреси на нову.",
    slugChangeAction: "Змінити адресу",
    // «Фільтри» — the status filter moved from the toolbar into the sheet.
    filterStatusTitle: "Статус",
    filterAll: "Усі",
    filterChip: (label: string) => `Статус: ${label}`,
    filtersApply: "Показати сторінки",
    headerMenuAria: "Інші дії зі сторінкою",
    // Form header + the sticky bar of a NEW page.
    newUnsaved: "Нова сторінка ще не збережена",
    formErrorsAlert: (count: number, fields: string) =>
      `Перевірте ${countLabel(count, ["поле", "поля", "полів"])}: ${fields}. Сторінку не збережено.`,
    formErrorsBar: (count: number) =>
      `Не збережено: ${countLabel(count, ["поле", "поля", "полів"])} з помилками`,
    // TASK-2673: a stale 409 on publish / unpublish from the list (Rule 8d).
    toastStatusStale:
      "Сторінку щойно змінив інший співробітник — список оновлено",
  },

  pageForm: {
    title: "Заголовок",
    slugPreview: (slug: string) => `Буде згенеровано: ${slug}`,
    content: "Вміст",
    contentPlaceholder: "Почніть писати вміст сторінки…",
    excerpt: "Короткий опис",
    excerptPlaceholder: "Короткий підсумок (необов'язково)",
    metaTitle: "SEO-заголовок",
    metaDescription: "SEO-опис",
    status: "Статус публікації",
    statusDraft: "Чернетка",
    statusScheduled: "Заплановано",
    statusPublished: "Опубліковано",
    scheduledAt: "Дата публікації",
    scheduledAtHint:
      "Сторінка автоматично опублікується у вказаний час (для статусу «Заплановано»).",
    submit: "Зберегти сторінку",
    errors: {
      titleRequired: "Вкажіть заголовок",
      titleMax: "Заголовок має містити не більше 255 символів",
      contentRequired: "Додайте вміст сторінки",
      slugMax: "Slug має містити не більше 255 символів",
      excerptMax: "Короткий опис має містити не більше 500 символів",
      scheduledAtRequired: "Вкажіть дату публікації для запланованої сторінки",
      // TASK-1984: the API would publish a past schedule at once, silently.
      scheduledAtPast:
        "Цей час уже минув. Оберіть момент у майбутньому або статус «Опубліковано».",
      // TASK-435 — a hub row whose slug names no hub renders nowhere.
      hubSlugRequired: "Оберіть розділ, для якого задаються мета-теги",
    },
    // TASK-435 — page kind: what this row is and where it will live.
    kind: "Вид сторінки",
    kindLegal: "Юридична — адреса /legal/…",
    kindInfo: "Довідкова — адреса /info/…",
    kindHub: "Хаб — мета-теги наявного розділу",
    kindHint:
      "Юридична — документ у розділі «Правова інформація». Довідкова — сторінка в розділі «Інформація та підтримка». " +
      "Хаб — не окрема сторінка, а заголовок і опис для розділу, який на сайті вже є.",
    hubSlug: "Розділ сайту",
    hubSlugPlaceholder: "Оберіть розділ…",
    hubSlugHint:
      "Для хаба адресу не вигадують: оберіть один із наявних розділів сайту. " +
      "Сторінка з іншою адресою просто ніде не показалася б.",
    hubContentHint:
      "На сайті цей текст не показується — у хаба немає власної сторінки. Опишіть тут, за що відповідає розділ, щоб наступному редактору було зрозуміло.",

    // Wave 198 (PagesProposal СР8–СР12, TASK-1069): sections + one sticky save.
    sectionsAria: "Розділи форми сторінки",
    sectionMain: "Основне",
    sectionContent: "Вміст",
    sectionSeo: "SEO і соцмережі",
    sectionPublish: "Публікація",
    sectionDirty: "є незбережені зміни",
    sectionError: "є помилка",
    address: "Адреса на сайті",
    addressPlaceholder: "створимо із заголовка",
    addressHint:
      "Залиште порожнім — адресу створимо із заголовка. Зміна адреси опублікованої сторінки спершу перепитає.",
    // TASK-1154 — the API refuses `content` over 100 000 characters (of the
    // stored HTML), so the form counts the same thing and says so before a 400.
    contentCounter: (count: string, max: string) =>
      `${count} з ${max} символів`,
    contentOver: (over: string) => `Скоротіть на ${over} символів`,
    contentMax: (max: string, over: string) =>
      `Текст довший за ${max} символів — скоротіть на ${over} символів або розбийте на дві сторінки.`,
    // TASK-1117 — nothing reads a page's tags yet (no index, no search), so
    // the hint says so instead of promising search — the category form's text.
    keywords: "Теги сторінки",
    keywordsHint:
      "Через кому. Для вашого впорядкування. Пошук на сайті їх поки що не враховує — щоб сторінку знаходили за словом, додайте його в заголовок чи текст.",
    statusAria: "Статус публікації",
    statusHint: "Для «Заплановано» з’явиться дата й час публікації.",
    statusHintDraft: "Чернетку видно лише тут, на сайті її немає.",
    statusHintInlined: (title: string) =>
      `Не знімайте з публікації: блок «${title}» на /info покаже запасний текст.`,
  },

  // --- Blog CMS (TASK-172) ----------------------------------------------------
  blogPosts: {
    metaTitle: "Блог — Адмін",
    metaTitleNew: "Створення статті — Адмін",
    metaTitleEdit: "Редагування статті — Адмін",
    // Wave 198 (BlogProposal БЛ1): the section's header; «Статті» is its tab.
    heading: "Блог",
    add: "Додати статтю",
    loadError: "Не вдалося завантажити статті. Спробуйте ще раз.",
    empty: "Статей ще немає. Створіть свою першу статтю.",
    // TASK-357: the table used to ask for `limit: 100` and show no page
    // controls — article 101 simply did not exist for the operator.
    // Wave 198: names only what the API searches (title + excerpt, not author).
    searchPlaceholder: "Заголовок або опис…",
    searchAria: "Пошук статей",
    colTitle: "Заголовок",
    colCategory: "Категорія",
    colStatus: "Статус",
    // TASK-436 — бейдж зʼявляється лише коли стаття прибрана зі списків, бо
    // саме це стан, якого не видно ніде інде (статус лишається «Опубліковано»).
    // Wave 198: a badge next to the status instead of its own column.
    unlistedBadge: "Не в списках",
    statusPublished: "Опубліковано",
    statusScheduled: "Заплановано",
    // TASK-430: «Заплановано» alone left the operator to open the post to find out
    // WHEN — and the date is the whole reason the row is not a draft.
    statusScheduledOn: (date: string) => `Заплановано на ${date}`,
    statusDraft: "Чернетка",
    publish: "Опублікувати",
    unpublish: "Зняти з публікації",
    // TASK-285: slug-rename guard on a publicly visible post.
    slugChangeConfirm: (oldSlug: string, newSlug: string) =>
      `Ви змінюєте адресу опублікованої статті з «${oldSlug}» на «${newSlug}». ` +
      `Стара адреса перестане працювати і випаде з результатів пошуку Google — ` +
      `але ми автоматично налаштуємо переадресацію зі старої адреси на нову. Продовжити?`,
    back: "← Блог",
    createHeading: "Нова стаття",
    editHeading: "Редагування статті",
    createSubmit: "Створити статтю",
    loadOneError: "Не вдалося завантажити статтю. Спробуйте ще раз.",
    toastCreated: "Статтю створено",
    toastCreateFailed: "Не вдалося створити статтю",
    toastUpdated: "Статтю оновлено",
    toastUpdateFailed: "Не вдалося оновити статтю",
    toastPublished: "Статтю опубліковано",
    toastUnpublished: "Статтю знято з публікації",
    toastStatusFailed: "Не вдалося змінити статус статті",
    toastDeleted: "Статтю видалено",
    toastDeleteFailed: "Не вдалося видалити статтю",
    // --- Wave 198, BlogProposal БЛ1–БЛ6 (TASK-1070) --------------------------
    sectionTabsAria: "Розділи блогу",
    tabPosts: "Статті",
    tabCategories: "Категорії",
    viewAll: "Усі",
    viewPublished: "Опубліковані",
    viewScheduled: "Заплановані",
    viewDrafts: "Чернетки",
    viewDefault: "Усі статті",
    colDate: "Дата",
    featuredBadge: "Головна",
    noCover: "без обкладинки",
    minutes: (minutes: number) => `${minutes} хв`,
    summaryFound: "Знайдено",
    sortNewest: "спочатку нові",
    itemForms: ["стаття", "статті", "статей"],
    filtersApply: "Показати статті",
    filterStatus: "Статус",
    filterStatusAria: "Статус публікації",
    filterCategory: "Категорія",
    filterCategoryAria: "Категорія статті",
    allCategories: "Усі категорії",
    chipCategory: (name: string) => `Категорія: ${name}`,
    rowActionsAria: (title: string) => `Дії зі статтею «${title}»`,
    rowEdit: "Редагувати",
    rowOpenSite: "Відкрити на сайті",
    rowDelete: "Видалити…",
    deleteTitle: (title: string) => `Видалити статтю «${title}»?`,
    deleteIrreversible: "Цю дію не можна скасувати.",
    // TASK-285: a published post may be in Google's index — deleting it leaves a
    // 404 with NO redirect.
    deleteIndexed:
      "Стаття опублікована і може бути в пошуковому індексі Google — після видалення адреса поверне помилку 404 без переадресації.",
    deleteListedHint:
      "Якщо хочете лише прибрати її з блогу — вимкніть «Показувати у списках».",
    deleteAction: "Видалити статтю",
    slugChangeTitle: "Змінити адресу статті?",
    slugChangeAction: "Змінити адресу",
    // TASK-2673: a stale 409 on publish / unpublish from the list (Rule 8d).
    toastStatusStale: "Допис щойно змінив інший співробітник — список оновлено",
  },

  blogPostForm: {
    title: "Заголовок",
    slug: "Адреса на сайті",
    slugPlaceholder: "створимо із заголовка",
    slugPreview: (slug: string) => `Буде згенеровано: ${slug}`,
    category: "Категорія",
    categoryPlaceholder: "Оберіть категорію",
    excerpt: "Короткий опис",
    excerptPlaceholder: "Короткий підсумок для карток та SEO",
    content: "Вміст",
    contentPlaceholder: "Почніть писати текст статті…",
    author: "Автор",
    coverImageUrl: "Зображення обкладинки",
    readingMinutes: "Час читання (хв)",
    featured: "Головна стаття тижня",
    status: "Статус публікації",
    statusDraft: "Чернетка",
    statusScheduled: "Заплановано",
    statusPublished: "Опубліковано",
    scheduledAt: "Дата публікації",
    scheduledAtHint:
      "Стаття автоматично опублікується у вказаний час (для статусу «Заплановано»).",
    submit: "Зберегти статтю",
    // TASK-436 — обидва перемикачі керують тим, ДЕ стаття зʼявляється, тож
    // підказка мусить називати наслідок, а не повторювати назву поля.
    featuredHint:
      "Стаття показується великим блоком угорі сторінки «Блог». Такою може бути лише одна — увімкнувши тут, зніміть у попередньої.",
    listed: "Показувати у списках",
    listedHint:
      "Вимкніть, щоб прибрати статтю зі списку блогу, з підказок пошуку і з блоку «Читайте також». Вона лишається опублікованою: доступна за прямим посиланням і присутня в карті сайту для пошукових систем.",
    errors: {
      titleRequired: "Вкажіть заголовок",
      titleMax: "Заголовок має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      excerptRequired: "Додайте короткий опис",
      excerptMax: "Короткий опис має містити не більше 500 символів",
      contentRequired: "Додайте текст статті",
      categoryRequired: "Оберіть категорію",
      authorRequired: "Вкажіть автора",
      authorMax: "Імʼя автора має містити не більше 120 символів",
      // TASK-2477: only a legacy saved link can fail here — the field has no link box.
      coverUrl:
        "Ця обкладинка не з медіатеки магазину — завантажте її ще раз або виберіть з медіатеки",
      readingInt: "Час читання має бути додатним цілим числом",
      scheduledAtRequired: "Вкажіть дату публікації для запланованої статті",
      // TASK-1984: the API's 409 BLOG_POST_SLUG_CONFLICT, under the slug.
      slugTaken: "Ця адреса вже зайнята іншою статтею. Змініть slug.",
      // TASK-1984: the API would publish a past schedule at once, silently.
      scheduledAtPast:
        "Цей час уже минув. Оберіть момент у майбутньому або статус «Опубліковано».",
      // TASK-1984: the DTO's `@MaxLength(2048)` on the cover link.
      coverUrlMax: (max: number) =>
        `Посилання на обкладинку має містити не більше ${max} символів`,
      contentMax: (max: string) =>
        `Текст задовгий — сайт приймає до ${max} символів розмітки`,
    },
    // TASK-424: the cover accepts a FILE as well as a link.
    coverUpload: {
      alt: "Обкладинка статті",
      empty: "Файл ще не завантажено.",
      upload: "Завантажити файл",
      replace: "Замінити файл",
      remove: "Прибрати",
      removeTitle: "Прибрати обкладинку?",
      removeDescription:
        "Поле очиститься, і після збереження стаття буде без обкладинки. Сам файл залишиться у сховищі.",
      hint: "JPEG, PNG, WebP або GIF — до 20 МБ; великі зменшимо самі.",
      toastUploaded: "Обкладинку завантажено — не забудьте зберегти статтю",
      errorTooLarge:
        "Файл завеликий — максимум 20 МБ. Стисніть зображення і спробуйте ще раз.",
      errorUnsupportedType:
        "Непідтримуваний формат. Дозволені JPEG, PNG, WebP і GIF.",
      errorGeneric: "Не вдалося завантажити файл. Спробуйте ще раз.",
    },
    // TASK-437 — у статті досі не було жодного керованого мета-тега: у видачу
    // йшли заголовок і короткий опис із картки. Підказки кажуть саме це, бо
    // інакше оператор не зрозуміє, навіщо заповнювати поле, яке «і так є».
    metaTitle: "SEO-заголовок",
    metaTitlePlaceholder: "Залиште порожнім, щоб використати заголовок статті",
    metaTitleHint:
      "Заголовок статті у результатах пошуку. Порожнє поле — береться заголовок статті (обрізаний до ~60 символів і з назвою магазину).",
    metaDescription: "SEO-опис",
    metaDescriptionPlaceholder: "Опис статті для результатів пошуку",
    metaDescriptionHint:
      "Текст під заголовком у Google. Порожнє поле — береться короткий опис, але він написаний для картки на сторінці блогу; окремий текст на ~155 символів зазвичай читається краще.",
    // --- Wave 198, BlogProposal БЛ7–БЛ10 (TASK-1070) -------------------------
    sectionsAria: "Розділи статті",
    sectionMain: "Основне",
    sectionContent: "Вміст",
    sectionCover: "Обкладинка",
    sectionShow: "Показ у блозі",
    sectionSeo: "SEO і соцмережі",
    sectionPublish: "Публікація",
    sectionDirty: "є незбережені зміни",
    sectionError: "є помилки",
    slugPrefix: "/blog/",
    slugHint:
      "Залиште порожнім — адресу створимо із заголовка. Зміна адреси опублікованої статті спершу перепитає.",
    excerptHint: "Показується в картці статті на сторінці блогу.",
    contentStatsEmpty: "Час читання порахуємо з тексту",
    contentStats: (minutes: number, words: string, images: string) =>
      `≈ ${minutes} хв читання · ${words} · ${images} — рахуємо з тексту`,
    wordForms: ["слово", "слова", "слів"],
    imageForms: ["зображення", "зображення", "зображень"],
    contentLength: (count: string, max: string) => `${count} з ${max} символів`,
    // The API stores the minutes the operator enters and does not derive them
    // (TASK-1177): the estimate is offered, never written behind their back.
    readingHint: "Порожнє поле — на сайті час читання не показується.",
    readingApply: (minutes: number) => `Підставити ≈ ${minutes} хв`,
    statusHintPublished: "Статтю видно на сайті.",
    statusHintDraft: "Чернетку видно лише тут, на сайті її немає.",
    fieldForms: ["поле", "поля", "полів"],
    errorsSummary: (count: string, fields: string) =>
      `Перевірте ${count}: ${fields}. Статтю не збережено.`,
  },

  // --- Rich-text "edit / preview" tab pair (page + blog forms, TASK-266) ------
  contentPreview: {
    tabEdit: "Редагування",
    tabPreview: "Перегляд",
    emptyContent: "Почніть писати, щоб побачити попередній перегляд…",
    // TASK-467 тримав тут групу `unsupported*` — банер «редактор показує не всю
    // розмітку» плюс кнопку «Все одно редагувати». TASK-547 прибрав і банер, і
    // ці рядки: схема редактора тепер збігається з серверним allow-list тег у
    // тег (зображення вміє ImageNode), тож попереджати більше нема про що.
    // Якщо колись доведеться повертати — дивись коментар над списком розширень
    // у `shared/ui/rich-text-editor/rich-text-editor.tsx`.
  },

  blogCategories: {
    metaTitle: "Категорії блогу — Адмін",
    add: "Додати категорію",
    loadError: "Не вдалося завантажити категорії. Спробуйте ще раз.",
    empty: "Категорій ще немає. Створіть першу категорію.",
    colName: "Назва",
    // TASK-295: no `colSort` — the order column is gone; order IS the row order.
    gridLabel: "Категорії блогу — порядок",
    // Wave 198 (КБ4): the form is a dialog over the list.
    createHeading: "Нова категорія",
    editHeading: "Редагувати категорію",
    createSubmit: "Створити категорію",
    loadOneError: "Не вдалося завантажити категорію. Спробуйте ще раз.",
    toastCreated: "Категорію створено",
    toastCreateFailed: "Не вдалося створити категорію",
    toastUpdated: "Категорію оновлено",
    toastUpdateFailed: "Не вдалося оновити категорію",
    toastDeleted: "Категорію видалено",
    // A 409 «has posts» gets its own dialog now (КБ3); this is any other refusal.
    toastDeleteFailed: "Не вдалося видалити категорію",
    // --- Wave 198, BlogCategoriesProposal КБ1–КБ6 (TASK-1072) ----------------
    searchPlaceholder: "Назва категорії…",
    orderHint:
      "Порядок рядків = порядок чипів категорій на сторінці «Блог». Перетягніть рядок за ⠿.",
    colSite: "На сайті",
    colPosts: "Статей",
    postsLink: "Статті →",
    postsLinkAria: (name: string) => `Статті категорії «${name}»`,
    siteLinkAria: (name: string) => `Категорія «${name}» на сайті`,
    rowActionsAria: (name: string) => `Дії з категорією «${name}»`,
    rowEdit: "Редагувати",
    rowShowPosts: "Показати статті",
    rowOpenSite: "Відкрити на сайті",
    rowDelete: "Видалити…",
    deleteTitle: (name: string) => `Видалити категорію «${name}»?`,
    deleteDescription: (slug: string) =>
      `Цю дію не можна скасувати. Адреси статей не зміняться; фільтр /blog?category=${slug} перестане діяти й покаже весь блог.`,
    deleteAction: "Видалити категорію",
    hasPostsTitle: (name: string) => `Категорію «${name}» не видалено`,
    hasPostsDescription:
      "У категорії є статті. Стаття не може бути без категорії, тому спершу перенесіть їх в іншу.",
  },

  blogCategoryForm: {
    name: "Назва",
    slug: "Адреса фільтра на сайті",
    slugPlaceholder: "створимо із назви",
    slugPreview: (slug: string) => `Буде згенеровано: ${slug}`,
    // TASK-295: no `sortOrder` label — the order field is gone from this form
    // (category order lives in the sortable categories grid).
    submit: "Зберегти",
    errors: {
      nameRequired: "Вкажіть назву",
      nameMax: "Назва має містити не більше 120 символів",
      slugMax: "Адреса має містити не більше 255 символів",
      // TASK-1984: the API's 409 BLOG_CATEGORY_SLUG_CONFLICT, under the slug.
      slugTaken: "Ця адреса вже зайнята іншою рубрикою. Змініть її.",
    },
    // --- Wave 198, BlogCategoriesProposal КБ4 (TASK-1072) --------------------
    slugPrefix: "/blog?category=",
    slugHint:
      "Порожньо — створимо із назви. Зміна зламає вже розіслані посилання на фільтр.",
    chipHint: "Показується чипом на сторінці «Блог» у тому ж порядку, що тут.",
  },

  // --- Homepage banners (TASK-186) --------------------------------------------
  banners: {
    metaTitle: "Банери — Адмін",
    metaTitleNew: "Створення банера — Адмін",
    metaTitleEdit: "Редагування банера — Адмін",
    heading: "Банери головної сторінки",
    add: "Додати банер",
    loadError: "Не вдалося завантажити банери. Спробуйте ще раз.",
    empty: "Банерів ще немає. Створіть свій перший банер.",
    colTitle: "Заголовок",
    colStatus: "Статус",
    // TASK-295: no `colSort` — the order column is gone; order IS the row order.
    placements: {
      HERO_SLIDE: "Головний слайдер",
      PROMO_TILE: "Промо-плитки",
      PROMO_BANNER: "Промо-банер",
      ANNOUNCEMENT_BAR: "Смуга оголошень",
    },
    /** Each placement section is its own grid — and says so. */
    gridLabel: (placement: string) => `Банери: ${placement} — порядок`,
    publish: "Опублікувати",
    unpublish: "Зняти з публікації",
    back: "← Банери",
    createHeading: "Новий банер",
    editHeading: "Редагування банера",
    createSubmit: "Створити банер",
    loadOneError: "Не вдалося завантажити банер. Спробуйте ще раз.",
    toastCreated: "Банер створено",
    toastCreateFailed: "Не вдалося створити банер",
    toastUpdated: "Банер оновлено",
    toastUpdateFailed: "Не вдалося оновити банер",
    toastPublished: "Банер опубліковано",
    toastUnpublished: "Банер знято з публікації",
    toastStatusFailed: "Не вдалося змінити статус банера",
    toastDeleted: "Банер видалено",
    toastDeleteFailed: "Не вдалося видалити банер",
    // TASK-2013: the API refuses a sixth active promo tile (409
    // `BANNER_PROMO_TILE_LIMIT`); scheduled tiles hold a slot too.
    errorPromoTileLimit:
      "Промоплиток може бути не більше 5 одночасно — опублікованих і запланованих разом. Зніміть з публікації одну з наявних або збережіть цю як чернетку.",

    // Wave 198 (TASK-1073, BannersProposal БН1–БН4). The display state is
    // derived from `status` + the publication window, never stored:
    // «Показується» = PUBLISHED inside its window, «Завершено» = PUBLISHED past
    // its end (until the scheduler takes it down), «Заплановано» = SCHEDULED.
    quickViews: {
      all: "Усі",
      live: "Показуються",
      scheduled: "Заплановані",
      ended: "Завершені",
      draft: "Чернетки",
    },
    displayStates: {
      live: "Показується",
      scheduled: "Заплановано",
      ended: "Завершено",
      draft: "Чернетка",
    },
    searchPlaceholder: "Заголовок або текст банера…",
    viewLockedHint:
      "Поки вибрано вид, порядок змінювати не можна: частину банерів сховано. Поверніться до «Усі».",
    // Where each placement sits on the storefront — under the section heading.
    placementWhere: {
      ANNOUNCEMENT_BAR:
        "Тонка смуга над шапкою на всіх сторінках. Тільки заголовок і посилання.",
      HERO_SLIDE: "Перший екран головної, слайди по черзі у цьому порядку.",
      // TASK-2013: up to five — two beside the slider, three in a row under it.
      PROMO_TILE: "До 5 плиток: 1–2 праворуч від слайдера, 3–5 рядом під ним.",
      PROMO_BANNER: "Широка смуга посередині головної.",
    },
    addHere: "Додати сюди",
    addHereAria: (placement: string) => `Додати банер у «${placement}»`,
    sectionEmpty: "Тут ще немає банерів.",
    colWindow: "Вікно показу",
    thumbEmpty: "без фото",
    ctaLine: (label: string) => `Кнопка «${label}» →`,
    linkLine: "Посилання →",
    windowUntil: (date: string) => `до ${date}`,
    windowFrom: (date: string) => `з ${date}`,
    windowEndless: "без кінця",
    windowDaysLeft: (days: number) =>
      `залишилось ${countLabel(days, ["день", "дні", "днів"])}`,
    windowDaysUntil: (days: number) =>
      `через ${countLabel(days, ["день", "дні", "днів"])}`,
    duplicate: "Дублювати",
    duplicateTitle: (title: string) => `${title} (копія)`,
    toastDuplicated: "Копію збережено як чернетку — вона в кінці свого місця",
    toastDuplicateFailed: "Не вдалося продублювати банер",
    moveGroup: "Перенести в",
    moveTo: (placement: string) => `${placement} — в кінець`,
    toastMoved: (placement: string) =>
      `Банер перенесено в «${placement}» — в кінець списку`,
    toastMoveFailed: "Не вдалося перенести банер",
    deleteAction: "Видалити…",
    deleteTitle: (title: string) => `Видалити банер «${title}»?`,
    deleteDescription:
      "Цю дію не можна скасувати. Якщо банер ще знадобиться — краще «Зняти з публікації».",
    deleteConfirmLabel: "Видалити банер",
    // TASK-2537: «Перенести в» refused as stale (409 STALE_WRITE).
    toastMoveStale: "Банер щойно змінив інший співробітник — список оновлено",
  },

  bannerForm: {
    placement: "Де показувати",
    placements: {
      HERO_SLIDE: "Головний слайдер",
      PROMO_TILE: "Промо-плитки",
      PROMO_BANNER: "Промо-банер",
      ANNOUNCEMENT_BAR: "Смуга оголошень",
    },
    title: "Заголовок",
    subtitle: "Підзаголовок",
    subtitlePlaceholder: "Додатковий текст (необов'язково)",
    imageUrl: "Зображення банера",
    ctaLabel: "Текст кнопки",
    ctaHref: "Куди веде кнопка",
    theme: "Оформлення",
    themePlaceholder: "accent, default…",
    // TASK-295: no `sortOrder` label — the order field is gone from this form
    // (banner order lives in the sortable grid of its placement).
    status: "Показ",
    statusDraft: "Чернетка",
    statusScheduled: "Заплановано",
    statusPublished: "Опубліковано",
    scheduledAt: "Показувати з",
    scheduledAtHint:
      "Банер автоматично опублікується у вказаний час (для статусу «Заплановано»).",
    submit: "Зберегти банер",
    errors: {
      titleRequired: "Вкажіть заголовок",
      titleMax: "Заголовок має містити не більше 255 символів",
      subtitleMax: "Підзаголовок має містити не більше 500 символів",
      imageUrlMax: "URL зображення має містити не більше 2048 символів",
      ctaLabelMax: "Текст кнопки має містити не більше 100 символів",
      ctaHrefMax: "Посилання кнопки має містити не більше 2048 символів",
      themeMax: "Тема має містити не більше 50 символів",
      scheduledAtRequired: "Вкажіть дату публікації для запланованого банера",
      // TASK-1984: the API would publish a past schedule at once, silently.
      scheduledAtPast:
        "Цей час уже минув. Оберіть момент у майбутньому або статус «Опубліковано».",
      // TASK-429: an end before the start is not a window.
      scheduledUntilBeforeStart:
        "Дата зняття має бути пізніше за дату публікації",
      // Wave 198 (БН8): a button with words and nowhere to go.
      ctaHrefRequired: "Є текст кнопки — оберіть, куди вона веде",
    },
    // TASK-424: the banner image accepts a FILE as well as a link.
    imageUpload: {
      alt: "Зображення банера",
      empty: "Файл ще не завантажено.",
      upload: "Завантажити файл",
      replace: "Замінити файл",
      remove: "Прибрати",
      removeTitle: "Прибрати зображення банера?",
      removeDescription:
        "Поле очиститься, і після збереження банер буде без зображення. Сам файл залишиться у сховищі.",
      hint: "JPEG, PNG, WebP або GIF — до 20 МБ; великі зменшимо самі.",
      toastUploaded: "Зображення завантажено — не забудьте зберегти банер",
      errorTooLarge:
        "Файл завеликий — максимум 20 МБ. Стисніть зображення і спробуйте ще раз.",
      errorUnsupportedType:
        "Непідтримуваний формат. Дозволені JPEG, PNG, WebP і GIF.",
      errorGeneric: "Не вдалося завантажити файл. Спробуйте ще раз.",
    },
    // TASK-429: the END of the publication window — the instant the scheduler
    // takes the banner down by itself, so a promo that must vanish on the 1st
    // needs nobody awake at midnight to remove it.
    scheduledUntil: "Зняти після",
    scheduledUntilHint:
      "Порожнє «Зняти після» — банер лишається, доки ви не знімете його вручну.",

    // Wave 198 (TASK-1073, BannersProposal БН5–БН9).
    sectionText: "Текст",
    sectionImage: "Зображення",
    sectionButton: "Кнопка",
    ctaLabelPlaceholder: "Наприклад, «Детальніше»",
    // «28 / 60»: the length the slot shows comfortably, not the API limit
    // (255 / 500) — a longer text still saves, the counter only turns amber.
    counter: (count: number, max: number) => `${count} / ${max}`,
    counterOver: "Довше, ніж зручно вміщається на сайті",
    // The proportion hint under the picture, per placement.
    imageHints: {
      HERO_SLIDE:
        "Для слайдера — широке, ≈ 2,2:1, від 1936×880 px. JPEG, PNG, WebP або GIF — до 20 МБ.",
      PROMO_TILE:
        "Для плитки — ≈ 1/3 ширини сторінки, висота за текстом; від 800×600 px. JPEG, PNG, WebP або GIF — до 20 МБ.",
      PROMO_BANNER:
        "Для промо-банера — на всю ширину, ≈ 1280 px; висота за текстом. JPEG, PNG, WebP або GIF — до 20 МБ.",
      ANNOUNCEMENT_BAR:
        "Смуга оголошень зображення не показує — поле можна лишити порожнім.",
    },
    themes: {
      auto: "Автоматично",
      primary: "Фіолетова",
      sale: "Червона «розпродаж»",
      success: "Зелена",
    },
    themeCustom: "Своє…",
    themeCustomLabel: "Свій ключ оформлення",
    // TASK-2013 (direction В): no more rotation by position — a tile with no
    // colour is a white card.
    themeHint: "«Автоматично» — біла плитка без кольору.",
    themeTilesOnly: "Колір зараз враховують лише промо-плитки.",
    errorSummary: (fields: readonly string[]) => {
      const quoted = fields.map((field) => `«${field}»`);
      const list =
        quoted.length > 1
          ? `${quoted.slice(0, -1).join(", ")} і ${quoted[quoted.length - 1]}`
          : (quoted[0] ?? "");
      return `Перевірте ${countLabel(fields.length, ["поле", "поля", "полів"])}: ${list}. Банер не збережено.`;
    },
    // TASK-2013: the promo-tile slots, explained before the API refuses.
    promoSlots: {
      counter: (used: number, max: number) =>
        `Зайнято місць для промоплиток: ${used} з ${max}`,
      layout:
        "Плитки 1–2 стоять праворуч від слайдера, 3–5 — рядом під ним. Опубліковані й заплановані плитки займають місце, чернетка — ні.",
      position: (n: number) =>
        n <= 2
          ? `Ця плитка стане №${n} — праворуч від слайдера.`
          : `Ця плитка стане №${n} — у ряду під слайдером.`,
      full: "Усі 5 місць уже зайнято — опублікувати чи запланувати цю плитку не вийде. Збережіть її як чернетку або зніміть з публікації одну з наявних.",
    },
    barNew: "Новий банер ще не збережений",
    barErrors: (count: number) =>
      `Не збережено: ${countLabel(count, ["поле", "поля", "полів"])} з помилками`,
  },

  // --- Live banner preview in the banner form (TASK-265) ----------------------
  bannerPreview: {
    heading: "Попередній перегляд",
    tabForm: "Форма",
    tabPreview: "Прев'ю",
    viewportDesktop: "Десктоп",
    viewportMobile: "Мобільний",
    emptyTitle: "Заголовок банера…",
    announcementBarNote:
      "Для «Смуга оголошень» використовуються лише заголовок і посилання кнопки.",
    // TASK-429: the preview is a SCALE MODEL of the real slot, so it has to say
    // which shape it is modelling — and, for the two placements that genuinely
    // have no fixed proportions, admit that instead of inventing one.
    scaleNote: "Прев'ю зменшене: пропорції відповідають сайту, розмір — ні.",
    // TASK-2013: the slider stand-in of the promo-tile layout.
    sliderGhost: "Слайдер",
    tileSlot: (n: number) => `Місце ${n}`,
    shape: {
      HERO_SLIDE:
        "Пропорції як на головній: ≈968×440 (2,2:1). На мобільному — на всю ширину, висота 420 px.",
      PROMO_TILE:
        "До 5 плиток: 1–2 праворуч від слайдера (ділять його висоту), 3–5 — рядом під ним, кожна ≈1/3 ширини. Сірі рамки — інші місця. Висота плиток під слайдером залежить від тексту.",
      PROMO_BANNER:
        "На всю ширину контенту (≈1280 px). Висота не фіксована: залежить від обсягу тексту.",
      ANNOUNCEMENT_BAR: "Смуга фіксованої висоти 40 px на всю ширину сторінки.",
    },
  },

  // --- Brands (TASK-189) ------------------------------------------------------
  brands: {
    metaTitle: "Бренди — Адмін",
    metaTitleNew: "Створення бренду — Адмін",
    metaTitleEdit: "Редагування бренду — Адмін",
    heading: "Бренди",
    add: "Додати бренд",
    // BR1: the API searches the NAME only — «або slug» is an API tail (TASK-1078).
    searchPlaceholder: "Назва бренду…",
    searchAria: "Пошук брендів за назвою",
    allStatuses: "Усі",
    statusActive: "Показується",
    statusInactive: "Приховано",
    colName: "Назва",
    colStatus: "Статус на сайті",
    activate: "Показати на сайті",
    deactivate: "Приховати з сайту…",
    loadError: "Не вдалося завантажити бренди. Спробуйте ще раз.",
    empty: "Брендів ще немає. Створіть свій перший бренд.",
    back: "← Бренди",
    createHeading: "Новий бренд",
    editHeading: "Редагування бренду",
    createSubmit: "Створити бренд",
    loadOneError: "Не вдалося завантажити бренд. Спробуйте ще раз.",
    toastCreated: "Бренд створено",
    toastCreateFailed: "Не вдалося створити бренд",
    toastUpdated: "Бренд оновлено",
    toastUpdateFailed: "Не вдалося оновити бренд",
    toastActivated: "Бренд активовано",
    toastDeactivated: "Бренд приховано",
    toastStatusFailed: "Не вдалося змінити статус бренду",
    // TASK-831: the brand's uuid, shown on its edit page so an old
    // `?brandId=<uuid>` link can be checked without database access.
    idLabel: "ID бренду",
    idHint:
      "Внутрішній ідентифікатор. Знадобиться, щоб перевірити старе посилання виду ?brandId=… або назвати бренд розробнику.",
    copyId: "Скопіювати ID",
    copyIdDone: "Скопійовано",
    copyIdFailed: "Не вдалося скопіювати — виділіть ID вручну",
    copyIdAria: "Скопіювати ID бренду",
    // TASK-840 (AD-CAT-12): the list showed names only — no way to tell a brand
    // in use from an empty one without opening the catalogue.
    colLogo: "Лого",
    logoAlt: (name: string) => `Логотип ${name}`,
    colProducts: "Товарів",
    colProductsHint:
      "Усі товари бренду, крім видалених, — і ті, що показуються, і приховані. Клік по числу відкриє їх у «Товарах».",
    // Wave 198, BrandsProposal БР1–БР10 (TASK-1078).
    description:
      "Бренди товарів. Видимі бренди потрапляють у фільтр «Бренд» на сайті; прихований бренд з фільтра зникає, а його товари лишаються в каталозі.",
    viewShown: "Показуються",
    viewHidden: "Приховані",
    summaryFound: "Знайдено",
    sortByName: "За назвою",
    itemForms: ["бренд", "бренди", "брендів"],
    viewDefault: "Усі бренди",
    colProductsHintAria: "Що рахує колонка «Товарів»",
    productsLinkAria: (count: number, name: string) =>
      `${countLabel(count, ["товар", "товари", "товарів"])} бренду «${name}» — відкрити в «Товарах»`,
    productsCount: (count: number) =>
      countLabel(count, ["товар", "товари", "товарів"]),
    rowActionsAria: (name: string) => `Дії з брендом «${name}»`,
    rowProducts: (count: number) => `Товари бренду (${count})`,
    hideTitle: (name: string) => `Приховати бренд «${name}» з сайту?`,
    hideBody: (count: number | undefined) =>
      count
        ? `Бренд зникне з фільтра «Бренд» у каталозі. Його ${countLabel(count, ["товар", "товари", "товарів"])} лишаться на сайті й у пошуку — щоб сховати і їх, приховайте товари. Повернути бренд можна будь-коли.`
        : "Бренд зникне з фільтра «Бренд» у каталозі. Повернути бренд можна будь-коли.",
    hideAction: "Приховати",
    viewOnlyNotice:
      "Ви можете переглядати бренди, але не змінювати. Щоб редагувати, попросіть власника надати право «Бренди: змінювати».",
    asideProducts: "Товарів",
    asideUpdated: "Змінено",
    technicalTitle: "Технічне: ID бренду",
    // TASK-2673: a stale 409 on the status toggle from the list (Rule 8d).
    toastStatusStale: "Бренд щойно змінив інший співробітник — список оновлено",
  },

  brandForm: {
    name: "Назва",
    slug: "Адреса в посиланні (slug)",
    slugPlaceholder: "Залиште порожнім — зробимо з назви",
    slugPreview: (slug: string) => `Буде: ${slug}`,
    // TASK-2477: names the image field's group (the link box is gone).
    logo: "Зображення логотипа",
    active: "Показувати на сайті",
    submit: "Зберегти",
    errors: {
      nameRequired: "Вкажіть назву бренду",
      nameMax: "Назва має містити не більше 255 символів",
      slugMax: "Slug має містити не більше 255 символів",
      // TASK-2477: only a legacy saved link can fail here — the field has no link box.
      logoUrl:
        "Цей логотип не з медіатеки магазину — завантажте його ще раз або виберіть з медіатеки",
      // БР7 — what the slug may contain, with an example (wave 198).
      slugPattern:
        "Лише малі латинські літери, цифри й дефіси — напр. «apple-inc».",
      // TASK-1984: the API's 409 BRAND_SLUG_CONFLICT, under the slug field.
      slugTaken:
        "Ця адреса вже зайнята іншим брендом — вкажіть іншу або змініть назву.",
    },
    // TASK-424: the brand logo is uploaded as a file.
    logoUpload: {
      alt: "Логотип бренду",
      empty: "Файл ще не завантажено.",
      upload: "Завантажити файл",
      replace: "Замінити файл",
      remove: "Прибрати",
      removeTitle: "Прибрати логотип бренду?",
      removeDescription:
        "Поле очиститься, і після збереження бренд буде без логотипа. Сам файл залишиться у сховищі.",
      hint: "Найкраще виглядає PNG на прозорому фоні. JPEG, PNG, WebP або GIF — до 20 МБ; великі зменшимо самі.",
      toastUploaded: "Логотип завантажено — не забудьте зберегти бренд",
      errorTooLarge:
        "Файл завеликий — максимум 20 МБ. Стисніть зображення і спробуйте ще раз.",
      errorUnsupportedType:
        "Непідтримуваний формат. Дозволені JPEG, PNG, WebP і GIF.",
      errorGeneric: "Не вдалося завантажити файл. Спробуйте ще раз.",
    },
    // Wave 198, BrandsProposal БР5–БР9 (TASK-1078).
    sectionMain: "Основне",
    sectionLogo: "Логотип",
    namePlaceholder: "Напр.: Apple",
    // The slug is the storefront FILTER value today; a `/brands/<slug>` page
    // with a redirect on rename is TASK-1080 — so the hint says only what is true.
    slugHint: (slug: string) =>
      `На сайті: фільтр каталогу /catalog?brand=${slug}.`,
    logoHintNew:
      "Логотипа ще немає — без нього в списку буде сірий квадрат із першими літерами назви.",
    activeHint:
      "Вимкніть, щоб прибрати бренд із фільтра «Бренд». Товари бренду лишаться в каталозі.",
    errorSummary: (count: number) =>
      `Не вдалося зберегти — виправте ${countLabel(count, ["поле", "поля", "полів"])} нижче.`,
  },

  // --- Add-on services / protection plans (TASK-174) ---------------------------
  addonServices: {
    metaTitle: "Додаткові послуги — Адмін",
    metaTitleNew: "Створення послуги — Адмін",
    metaTitleEdit: "Редагування послуги — Адмін",
    heading: "Додаткові послуги",
    intro:
      "Гарантії, страхування, налаштування — те, що покупець може додати до товару в кошику. " +
      "Де саме послуга пропонується, задає шаблон категорії, а виняток — форма товару.",
    add: "Додати послугу",
    // The API searches the NAME only (`AddonServiceListQueryDto.search`) — the
    // artboard's «Назва або опис…» waits for it (wave 198 API tail).
    searchPlaceholder: "Пошук за назвою…",
    searchAria: "Пошук послуг за назвою",
    statusActive: "Показується",
    statusInactive: "Приховано",
    colName: "Послуга",
    colPrice: "Ціна",
    colStatus: "Статус",
    activate: "Показати в кошику",
    deactivate: "Приховати",
    loadError: "Не вдалося завантажити послуги. Спробуйте ще раз.",
    empty: "Послуг ще немає. Створіть першу послугу.",
    createHeading: "Нова послуга",
    createSubmit: "Створити послугу",
    loadOneError: "Не вдалося завантажити послугу. Спробуйте ще раз.",
    toastCreated: "Послугу створено",
    toastCreateFailed: "Не вдалося створити послугу",
    toastUpdated: "Послугу оновлено",
    toastUpdateFailed: "Не вдалося оновити послугу",
    toastActivated: "Послуга знову показується в кошику",
    toastDeactivated: "Послугу приховано",
    toastStatusFailed: "Не вдалося змінити статус послуги",

    // Wave 198 (AddonServicesProposal ДП1–ДП10, TASK-1083): the registry, the
    // per-row pending state, the hide confirmation and the form dialog.
    viewAll: "Усі",
    viewShown: "Показуються",
    viewHidden: "Приховані",
    summaryFound: "Знайдено",
    itemForms: ["послуга", "послуги", "послуг"],
    free: "Безкоштовно",
    statusHiding: "Приховуємо…",
    statusShowing: "Показуємо…",
    hideFromCart: "Приховати з кошика…",
    hideTitle: (name: string) => `Приховати «${name}»?`,
    // Generic on purpose: WHERE the service is offered (which category, which
    // products) is not in the list payload — the artboard's «в категорії
    // «Смартфони»» waits for that summary (API tail).
    hideBody:
      "Послуга зникне з кошика в усіх категоріях і товарах, де її пропонують. " +
      "Ті, хто вже купив її, нічого не втратять — оформлені замовлення не зміняться. " +
      "Повернути можна будь-коли.",
    viewOnly: "Ви можете переглядати послуги, але не змінювати.",
    notFound: "Послугу не знайдено — можливо, її вже немає.",
    emptyStatusTitle: (shown: boolean) =>
      shown ? "Немає послуг, що показуються" : "Немає прихованих послуг",
    emptyReset: "Показати всі",
    // TASK-2673: a stale 409 on the status toggle from the list (Rule 8d).
    toastStatusStale:
      "Послугу щойно змінив інший співробітник — список оновлено",
  },

  addonServiceForm: {
    name: "Назва",
    description: "Опис для покупця",
    descriptionPlaceholder: "Що саме входить у послугу…",
    price: "Ціна",
    priceHint:
      "0 — послуга безкоштовна. Ціну для окремого товару можна змінити у формі товару.",
    active: "Показувати в кошику",
    activeHint:
      "Вимкніть — послуга зникне з кошика в усіх категоріях і товарах. Оформлені замовлення не зміняться.",
    submit: "Зберегти",
    errors: {
      nameRequired: "Вкажіть назву послуги.",
      nameMax: "Назва має містити не більше 255 символів",
      descriptionMax: "Опис має містити не більше 300 символів",
      priceRequired:
        "Вкажіть ціну — 0 або більше. Якщо послуга безкоштовна, напишіть 0.",
      // TASK-1984: parsed by the money helper — digits, up to 2 decimals.
      priceNumber:
        "Ціна — число до двох знаків після коми, напр. 199 або 199,50",
      priceNonNegative:
        "Вкажіть ціну — 0 або більше. Якщо послуга безкоштовна, напишіть 0.",
    },

    // Wave 198 (AddonServicesProposal ДП4–ДП7, TASK-1083).
    namePlaceholder: "Напр.: Наклеювання захисного скла",
    descriptionHint: "Покупець бачить його в кошику біля галочки послуги.",
    currency: "₴",
    counter: (count: number, max: number) => `${count} / ${max}`,
    counterAria: (label: string, count: number, max: number) =>
      `${label}: ${count} з ${max} символів`,
    formAlert: (count: number) =>
      `Не вдалося зберегти — виправте ${countLabel(count, ["поле", "поля", "полів"])} нижче.`,
  },

  // --- Site contact settings (TASK-154) ---------------------------------------
  siteContact: {
    metaTitle: "Контакти — Адмін",
    heading: "Контакти",
    subheading:
      "Показуються у футері, на сторінці «Контакти» і в листах покупцям.",
    loadError: "Не вдалося завантажити контакти. Спробуйте ще раз.",
    toastUpdated: "Контакти оновлено",
    toastUpdateFailed: "Не вдалося оновити контакти",
  },

  siteContactForm: {
    email: "Пошта підтримки",
    emailPlaceholder: "support@example.ua",
    phone: "Телефон",
    phonePlaceholder: "+380 44 000 0000",
    workingHours: "Години роботи",
    workingHoursPlaceholder: "Пн–Нд: 9:00 – 20:00",
    workingHoursClosed: "Вихідний",
    workingHoursOpenAria: (day: string) => `${day} — час відкриття`,
    workingHoursCloseAria: (day: string) => `${day} — час закриття`,
    workingHoursPreviewInvalid:
      "виправте помилки в розкладі, щоб побачити результат",
    workingHoursAllClosedWarning:
      "Усі дні позначено як вихідні — відвідувачі побачать, що магазин не працює жодного дня.",
    workingHoursRawNotice:
      "Поточне значення збережено як довільний текст. Відредагуйте його нижче або перейдіть на структурований редактор — він замінить текст на розклад за днями.",
    workingHoursSwitchToStructured: "Перейти на структурований редактор",
    viberLink: "Viber",
    viberLinkPlaceholder: "https://viber.me/…",
    telegramLink: "Telegram",
    telegramLinkPlaceholder: "https://t.me/…",
    instagramLink: "Instagram",
    instagramLinkPlaceholder: "https://instagram.com/…",
    submit: "Зберегти",
    errors: {
      emailInvalid: "Вкажіть коректну електронну пошту",
      urlInvalid: "Вкажіть коректний URL (https://…)",
      workingHoursTimesRequired: "Вкажіть час відкриття та закриття",
      workingHoursCloseAfterOpen:
        "Час закриття має бути пізніше часу відкриття",
      // TASK-1053: the two ways a buyer reaches the shop are required (Н1 «*»).
      emailRequired: "Вкажіть пошту підтримки",
      phoneRequired: "Вкажіть телефон",
    },
    // Хвиля 198 (TASK-1053, Н1).
    sectionContact: "Як з вами зв'язатися",
    sectionMessengers: "Месенджери й соцмережі",
    // TASK-1984: the shop's own number is international (0 800, foreign lines).
    phoneHint:
      "Від 9 до 15 цифр, можна 0 800 чи закордонний — на сайті з'явиться так, як ви його вкажете",
    workingHoursOpen: "Працюємо",
    // The switch is ON for a working day; its name says what ON means.
    workingHoursOpenDayAria: (day: string) => `${day} — працюємо`,
    copyMonday: "Як у понеділок — на всі будні",
    previewHeading: "Так побачать на сайті",
    previewTitle: "Контакти",
    previewEmptyMessengers: "Порожні месенджери на сайті не показуються.",
    // «Незбережені зміни: …» in the sticky bar.
    dirtyContact: "пошта й телефон",
    dirtyHours: "години роботи",
    dirtyMessengers: "месенджери",
  },

  // Search-index maintenance (TASK-377). Written for a non-technical operator:
  // the word «індекс» never appears without an explanation of what it costs them
  // when it is stale.
  searchIndex: {
    metaTitle: "Пошук — Адмін",
    heading: "Пошук на сайті",
    subheading:
      "Швидкий покажчик товарів і статей блогу. Зазвичай оновлюється сам.",
    whenHeading: "Коли це потрібно",
    whenReasons: [
      "Покупці не знаходять товар, який точно є в каталозі.",
      "Щойно завантажили каталог постачальника або великий список товарів.",
      "Магазин перенесли на інший сервер або базу відновили з резервної копії.",
      "Опублікована стаття блогу не знаходиться пошуком.",
    ],
    safetyNote:
      "Перебудова безпечна: поки вона триває, пошук продовжує працювати на старих даних. Для великого каталогу це може зайняти до хвилини.",
    button: "Перебудувати покажчик",
    buttonPending: "Перебудовуємо…",
    // TASK-525 — the rebuild covers the blog too, and says so: an empty blog
    // index must be visible here rather than hidden behind a product count.
    toastDone: (products: number, posts: number) =>
      `Покажчик оновлено: товарів — ${products}, статей — ${posts}`,
    toastFailed: "Не вдалося перебудувати покажчик. Спробуйте ще раз.",
    // TASK-1053 (Н3): the card that holds the rebuild. The mockup's counts and
    // «оновлено …» need an index-status endpoint the API does not have yet.
    indexHeading: "Покажчик",
  },

  seoSettings: {
    metaTitle: "SEO — Адмін",
    heading: "SEO",
    subheading: "Як магазин виглядає в Google, соцмережах і для AI-асистентів.",
    loadError: "Не вдалося завантажити SEO-налаштування. Спробуйте ще раз.",
    toastUpdated: "SEO-налаштування оновлено",
    toastUpdateFailed: "Не вдалося оновити SEO-налаштування",
    // Хвиля 198 (TASK-1053, Н2): the section nav and what its dots mean.
    navAria: "Розділи SEO",
    navOk: "заповнено",
    navNeedsAttention: "варто перевірити",
  },

  seoSettingsForm: {
    // Read under the section «За замовчуванням» (TASK-1053), hence the short name.
    defaultMetaTitle: "Заголовок сайту",
    // Placeholders are neutral examples on purpose (TASK-433): they used to
    // spell out one particular shop's name and domain, which read like a
    // pre-filled value rather than a hint — and the shop in question was not
    // this one. Where a real value is genuinely more useful than a shape hint
    // (the OG-image path), the placeholder is a function of the storefront host
    // instead, so the parsing stays out of this constants module.
    defaultMetaTitlePlaceholder: "Ваш магазин — аксесуари для смартфонів",
    defaultMetaTitleHint:
      "Заголовок у вкладці браузера та в результатах пошуку для сторінок, у яких немає ні власного SEO-заголовка, ні назви (наприклад, головна). Сторінка з назвою завжди бере заголовок з назви за шаблоном нижче.",
    defaultMetaDescription: "Опис сайту",
    defaultMetaDescriptionPlaceholder:
      "Мультибрендовий магазин аксесуарів та Apple-техніки. Доставка по Україні.",
    defaultMetaDescriptionHint:
      "Короткий опис магазину (1–2 речення), який Google показує під заголовком у результатах пошуку — для сторінок, у яких немає ні власного SEO-опису, ні тексту, з якого його можна взяти.",
    titleTemplate: "Шаблон заголовка сторінки",
    titleTemplatePlaceholder: "%s | Ваш магазин",
    titleTemplateHint:
      "Шаблон заголовка сторінки. %s буде замінено на назву конкретної сторінки. Залиште порожнім — і ми додамо назву магазину після заголовка автоматично.",
    defaultOgImage: "Зображення для соцмереж (OG-картинка)",
    defaultOgImageHint:
      "Картинка для попереднього перегляду, коли посилання на магазин поширюють у соцмережах чи месенджерах (Facebook, Telegram, Viber).",
    googleSiteVerification: "Код підтвердження Google Search Console",
    googleSiteVerificationPlaceholder: "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
    googleSiteVerificationHint:
      "Вставте код підтвердження з Google Search Console — досить самого коду (значення content), але якщо вставите весь HTML-тег цілком, ми самі виріжемо з нього потрібну частину.",
    bingSiteVerification: "Код підтвердження Bing Webmaster Tools",
    bingSiteVerificationPlaceholder: "1234ABCD5678EFGH9012IJKL3456MNOP",
    bingSiteVerificationHint:
      "Необов'язково. Те саме для Bing Webmaster Tools — альтернативної до Google пошукової системи. Можна залишити порожнім.",
    llmsTxtSummary: "Опис для AI-асистентів (llms.txt)",
    llmsTxtSummaryPlaceholder:
      "Магазин аксесуарів для смартфонів та Apple-техніки в Україні…",
    llmsTxtSummaryHint:
      "Короткий опис вашого бізнесу для AI-асистентів на кшталт ChatGPT. Замінює вступний абзац у файлі /llms.txt. Залиште порожнім — використаємо стандартний опис.",
    additionalSameAsLinks: "Додаткові посилання на профілі бренду",
    additionalSameAsLinksPlaceholder:
      "https://facebook.com/ваша-сторінка\nhttps://youtube.com/@ваш-канал",
    additionalSameAsLinksHint:
      "Посилання на офіційні сторінки магазину в інших мережах (Facebook, YouTube, LinkedIn тощо) — по одному в рядку. Це показує пошуковим системам, що це офіційні профілі вашого бренду.",
    submit: "Зберегти",
    errors: {
      urlInvalid: "Вкажіть коректний URL (https://…)",
      metaTitleTooLong: "Заголовок задовгий (максимум 255 символів)",
      metaDescriptionTooLong: "Опис задовгий (максимум 500 символів)",
      titleTemplateTooLong: "Шаблон задовгий (максимум 255 символів)",
      titleTemplateNoToken:
        "Шаблон має містити рівно один символ %s (без інших знаків %)",
      llmsTxtSummaryTooLong: "Опис задовгий (максимум 2000 символів)",
      siteVerificationTooLong:
        "Код підтвердження задовгий (максимум 255 символів)",
      sameAsInvalid:
        "Кожне посилання має бути коректним URL (https://…), по одному в рядку.",
      siteNameTooLong: "Назва задовга (максимум 120 символів)",
      // TASK-1984: the DTO's @MaxLength(500) / @ArrayMaxSize(20).
      ogImageTooLong: "Посилання задовге (максимум 500 символів)",
      sameAsTooLong: "Кожне посилання — не довше 500 символів",
      sameAsTooMany: "Не більше 20 посилань",
    },
    // Store name (TASK-433) — rendered first in the form; the keys sit at the
    // end of the block only to keep concurrent waves from colliding here.
    siteName: "Назва магазину",
    /**
     * Takes the fallback brand (`dict.brand`) rather than spelling a name out:
     * that IS what the storefront shows while the field is empty, so the hint
     * stays true after a rename instead of becoming a second hardcoded name.
     */
    siteNamePlaceholder: (fallback: string) => `Наприклад: ${fallback}`,
    siteNameHint:
      "Як магазин називається для відвідувача й для Google: підставляється у заголовок вкладки браузера, у прев'ю посилання в месенджерах і соцмережах, у підпис листів і в машинну розмітку для пошукових систем. Залиште порожнім — використаємо стандартну назву.",
    // Deliberately a separate, blunt line rather than a footnote inside the
    // hint: the owner WILL change this field expecting the logo to follow.
    siteNameLogoNote:
      "Напис у самому логотипі поки змінюється в коді — якщо ви завантажили логотип-картинку, він теж лишиться без змін. Напишіть розробнику, якщо треба оновити і його.",
    // TASK-552: two SERP samples in the real tier order (own → name → default).
    // TASK-1053: they are the two positions of the preview's switch now.
    previewNamedHeading: "Сторінка з назвою",
    previewNamedNote: (name: string) =>
      `Приклад — товар «${name}» без власних SEO-полів: заголовок і опис беруться з самої сторінки, заголовок — за шаблоном. Значення за замовчуванням тут не з'являються: зміст сторінки завжди важливіший.`,
    previewUnnamedHeading: "Сторінка без змісту",
    previewUnnamedNote:
      "Приклад — сторінка без SEO-полів і без назви чи опису (наприклад, головна або загальний список). Лише тут показуються заголовок і опис за замовчуванням.",
    // Хвиля 198 (TASK-1053, Н2/Н5).
    sectionStore: "Магазин і логотип",
    sectionDefaults: "За замовчуванням",
    sectionSocial: "Соцмережі",
    sectionVerification: "Верифікація",
    sectionAi: "AI-асистенти",
    previewHeading: "Так виглядатиме в Google",
    previewSampleAria: "Приклад сторінки",
    // TASK-1175 (UI part): an empty default title is a recommendation, not a
    // validation error — saving stays allowed.
    emptyTitleWarning:
      "Заголовок сайту за замовчуванням порожній — сторінки без власного заголовка (наприклад, головна) у Google матимуть лише назву магазину.",
    emptyTitleRecommendation: "Рекомендуємо заповнити: 30–60 символів.",
    // One-line summaries of the folded sections. «задано», not «підтверджено»:
    // the panel stores the code, it cannot know whether Google accepted it.
    summaryOgSet: "OG-картинка задана",
    summaryOgUnset: "OG-картинка не задана",
    summarySameAs: (n: number) => `профілів бренду: ${n}`,
    summaryGoogleSet: "Google Search Console — код задано",
    summaryGoogleUnset: "Google Search Console не задано",
    summaryBingSet: "Bing — код задано",
    summaryBingUnset: "Bing не задано",
    summaryLlmsCustom: "опис для llms.txt — свій",
    summaryLlmsDefault: "опис для llms.txt — стандартний",
  },

  // --- Store logo upload (TASK-299) -------------------------------------------
  storeLogo: {
    heading: "Логотип магазину",
    hint: "Показується у шапці сайту та в адмін-панелі. SVG, PNG, WebP або JPG — до 1 МБ. Найкраще виглядає горизонтальний логотип на прозорому фоні.",
    alt: "Логотип магазину",
    empty: "Логотип ще не завантажено — поки що показується стандартна назва.",
    upload: "Завантажити логотип",
    replace: "Замінити логотип",
    delete: "Видалити логотип",
    deleteTitle: "Видалити логотип?",
    deleteDescription:
      "Сайт і адмін-панель повернуться до текстової назви магазину. Сам файл лишиться в медіатеці — його можна обрати знову.",
    toastUploaded: "Логотип оновлено",
    toastDeleted: "Логотип видалено",
    toastDeleteFailed: "Не вдалося видалити логотип",
    // Upload errors are mapped from the API status: 413 = too large,
    // 415 = wrong/false file type, 400 = rejected (e.g. an SVG left unsafe
    // after sanitization), anything else = generic.
    errorTooLarge: "Файл завеликий — максимум 1 МБ. Стисніть зображення.",
    errorUnsupportedType:
      "Непідтримуваний формат. Дозволені SVG, PNG, WebP і JPG.",
    errorRejected:
      "Не вдалося обробити файл. Перевірте, що це справжнє зображення, і спробуйте інший файл.",
    errorGeneric: "Не вдалося завантажити логотип. Спробуйте ще раз.",
    // TASK-2041 — choosing the logo from the media library.
    pickerAria: "Обрати логотип з медіатеки",
    errorLibraryRejected:
      "Це зображення не підходить для логотипа. Оберіть SVG, PNG, WebP або JPG.",
    errorPickFailed:
      "Не вдалося встановити логотип з медіатеки. Спробуйте ще раз.",
    // TASK-2517 — the asset was deleted (another tab) while it was being picked.
    errorPickGone:
      "Цього файлу вже немає в медіатеці — його щойно видалили. Оберіть інший або завантажте новий.",
  },

  // --- FAQ (TASK-242) ---------------------------------------------------------
  faq: {
    metaTitle: "FAQ — Адмін",
    metaTitleNew: "Нове запитання — Адмін",
    metaTitleEdit: "Редагування запитання — Адмін",
    heading: "Часті запитання (FAQ)",
    add: "Додати запитання",
    colQuestion: "Запитання",
    colStatus: "Статус",
    statusActive: "Показується",
    statusInactive: "Приховано",
    activate: "Показати",
    deactivate: "Приховати",
    loadError: "Не вдалося завантажити запитання. Спробуйте ще раз.",
    empty: "Запитань ще немає. Додайте перше запитання.",
    createHeading: "Нове запитання",
    editHeading: "Редагувати запитання",
    createSubmit: "Додати запитання",
    toastCreated: "Запитання додано",
    toastCreateFailed: "Не вдалося додати запитання",
    toastUpdated: "Запитання оновлено",
    toastUpdateFailed: "Не вдалося оновити запитання",
    toastActivated: "Запитання показується",
    toastDeactivated: "Запитання приховано",
    toastStatusFailed: "Не вдалося змінити статус запитання",
    toastDeleted: "Запитання видалено",
    toastDeleteFailed: "Не вдалося видалити запитання",

    // TASK-428: the list became a drag-reorderable grid — the hand-typed «Порядок»
    // column and its form field are gone, so the grid needs its own accessible name.
    gridLabel: "Часті запитання — порядок",
    reorderHint:
      "Порядок рядків = порядок на сайті. Перетягніть рядок за ⠿; клік по рядку розгортає відповідь.",

    // Wave 198 (FaqProposal ЧП1–ЧП8, TASK-1075): accordion rows, views, «⋯»,
    // the form as a dialog over the list.
    subheadingLead: "Показуються на сторінці",
    subheadingTail:
      "«Інформація та підтримка» в цьому порядку й допомагають клієнтам (та пошуковим системам) швидко знайти відповідь.",
    infoLinkAria: "Відкрити /info на сайті (нова вкладка)",
    viewAll: "Усі",
    viewShown: "Показуються",
    viewHidden: "Приховані",
    viewLockedHint:
      "Поки вибрано вид, порядок змінювати не можна: тут видно лише частину списку. Оберіть «Усі».",
    searchPlaceholder: "Запитання або текст відповіді…",
    searchLabel: "Пошук запитань",
    answerToggleAria: (question: string) => `Відповідь на «${question}»`,
    rowActionsAria: (question: string) => `Дії із запитанням «${question}»`,
    deleteItem: "Видалити…",
    deleteTitle: "Видалити запитання?",
    deleteBody: (question: string) =>
      `«${question}» зникне зі сторінки /info. Цю дію не можна скасувати — якщо запитання ще знадобиться, краще «Приховати».`,
    deleteAction: "Видалити запитання",
    notFound: "Запитання не знайдено — можливо, його вже видалили.",
    // TASK-2537: «Показати» / «Приховати» refused as stale (409 STALE_WRITE).
    toastStatusStale:
      "Запитання щойно змінив інший співробітник — список оновлено",
  },

  faqForm: {
    question: "Запитання",
    questionPlaceholder: "Скільки коштує доставка?",
    questionHint: "Одне речення — так, як його поставив би клієнт.",
    answer: "Відповідь",
    answerPlaceholder:
      "Доставка Новою Поштою — за тарифом перевізника, вартість видно під час оформлення…",
    answerHint: "Простою мовою; клієнт побачить її, коли розгорне запитання.",
    isActive: "Показувати на сайті",
    isActiveHint:
      "Приховані запитання не видно клієнтам, але вони лишаються тут, щоб увімкнути знову.",
    submit: "Зберегти",
    errors: {
      questionRequired: "Вкажіть запитання",
      questionMax: "Запитання має містити не більше 500 символів",
      answerRequired: "Вкажіть відповідь",
      answerMax: "Відповідь має містити не більше 5000 символів",
    },

    // Wave 198 (FaqProposal ЧП4–ЧП8): counters against the API's own limits,
    // the /info preview and the one-line summary of a refused submit.
    counter: (count: number, max: number) => `${count} / ${max}`,
    counterAria: (label: string, count: number, max: number) =>
      `${label}: ${count} з ${max} символів`,
    preview: "Так виглядатиме на /info",
    formAlert:
      "Заповніть запитання й відповідь — без них на сайті вийде порожній пункт.",
  },

  // --- Orders (TASK-115) ------------------------------------------------------
  // NB: raw status enum values (PENDING…) are intentionally left untranslated —
  // user-facing status labels are owned by TASK-129.
  orders: {
    // Marks an order placed without an account (TASK-338). Worth showing rather
    // than leaving blank: it tells the operator there is no order history behind
    // this buyer and no account to look them up by — only the contact they typed.
    guestBadge: "гість",
    metaTitle: "Замовлення — Адмін",
    metaTitleDetail: (id: string) => `Замовлення ${id} — Адмін`,
    heading: "Замовлення",
    filterStatusAria: "Фільтр за статусом",
    tabNew: "Нові",
    tabProcessing: "В обробці",
    tabShipped: "Відправлені",
    tabAll: "Усі",
    loadError: "Не вдалося завантажити замовлення. Спробуйте ще раз.",
    emptyStatus: (s: string) => `Немає замовлень зі статусом «${s}».`,
    empty: "Замовлень ще немає.",
    colOrder: "Замовлення",
    colCustomer: "Клієнт",
    colStatus: "Статус",
    colPayment: "Оплата",
    colTotal: "Сума",
    colCreated: "Створено",
    // TASK-276: names the card-mode row group for screen readers.
    rowAria: (id: string) => `Замовлення ${id}`,
    back: "← Замовлення",
    title: (id: string) => `Замовлення #${id}`,
    timeline: (created: string, updated: string) =>
      `Створено ${created} · оновлено ${updated}`,
    updateStatus: "Змінити статус",
    itemProduct: "Товар",
    itemUnitPrice: "Ціна за од.",
    itemQty: "К-сть",
    itemLineTotal: "Сума",
    viewProductAria: (name: string) => `Редагувати «${name}»`,
    customer: "Клієнт",
    summary: "Підсумок",
    subtotal: "Проміжна сума",
    discount: "Знижка",
    shipping: "Доставка",
    tax: "Податок",
    total: "Разом",
    billingAddress: "Платіжна адреса",
    notes: "Примітка клієнта",
    loadOneError: "Не вдалося завантажити замовлення. Спробуйте ще раз.",
    // TASK-254: stock-hold badges on the order detail page.
    holdsStock: (n: number) => `Тримає залишок: ${n} шт`,
    restockedAt: (time: string) => `Залишок повернуто ${time}`,
    // TASK-251: order status/payment history timeline.
    timelineHeading: "Історія",
    timelineLoadError: "Не вдалося завантажити історію змін.",
    timelineEmpty: "Історія змін порожня.",

    // --- Free-text search (TASK-336) ------------------------------------------
    // Deliberately does NOT mention "ID": what an operator has on the phone is a
    // number the customer read off an email, or a phone number — never a UUID.
    searchPlaceholder: "Номер, телефон або email…",
    searchAria: "Пошук замовлень",

    // --- Operator-editable fields (TASK-335 / TASK-336) -----------------------
    trackingNumber: "ТТН (Нова Пошта)",
    trackingNumberPlaceholder: "20450000000001",
    // Says out loud that we do NOT create the waybill: creating one needs a
    // counterparty in the client's NP account, so the number is copied in from
    // the courier's own interface.
    trackingNumberHint:
      "Введіть номер накладної з кабінету Нової Пошти — рівно 14 цифр (пробіли можна). Якщо замовлення вже «Відправлено», клієнт отримає лист із номером для відстеження.",
    // TASK-426: the rule is 14 DIGITS, not «до 64 символів» — and the operator
    // must read the real rule off the field, because saving a wrong ТТН on a
    // SHIPPED order emails the customer a tracking link that leads nowhere.
    trackingNumberInvalid: "ТТН Нової Пошти — рівно 14 цифр.",
    internalNotes: "Внутрішні примітки",
    internalNotesPlaceholder: "Нотатка для команди…",
    // The whole point of TASK-336: this field and `notes` are different things,
    // and the operator must see which one they are typing into.
    internalNotesHint: "Бачить лише команда. Клієнту не показується ніколи.",
    internalNotesInvalid: "Примітка — до 2000 символів.",
    customerNotesHint: "Це написав клієнт при оформленні.",
    detailsSave: "Зберегти",
    detailsSaved: "Дані замовлення збережено.",
    detailsFailed: "Не вдалося зберегти. Спробуйте ще раз.",

    // --- Address edit before shipment (TASK-341) ------------------------------
    // AD-ORD-63 / TASK-1974: the control edits the method, the point, the
    // agreed cost and the recipient — not «the address».
    addressEdit: "Змінити доставку й контакти",
    addressEditCancel: "Скасувати",
    addressSave: "Зберегти доставку",
    addressSaved: "Доставку й контакти оновлено.",
    // Explains the ABSENCE of the button rather than leaving a dead control:
    // once the parcel is with the courier, the address on the waybill is the one
    // that counts and editing the order would only make the record disagree.
    addressLockedHint:
      "Адресу можна змінити лише до відправлення — замовлення вже передано перевізнику.",

    // --- Operator-created (phone) orders (TASK-341) ---------------------------
    createHeading: "Нове замовлення",
    createMetaTitle: "Нове замовлення — Адмін",
    createCta: "Створити замовлення",
    // Line editing is deliberately NOT implemented server-side: changing lines
    // means returning and re-reserving stock atomically while recomputing totals
    // against the discount and add-on invariants. Saying so beats an operator
    // hunting for a button that does not exist.
    itemsLockedHint:
      "Склад замовлення не редагується після створення. Щоб змінити позиції — скасуйте це замовлення й створіть нове.",

    // --- Returns cross-link (TASK-340) ----------------------------------------
    returnsForOrder: "Повернення",

    // `detailsFailedTracking` (TASK-426) stood here until TASK-1984: a refused
    // ТТН now says `trackingNumberInvalid` under its field, from the API's
    // `fieldErrors` — the toast that repeated it was the same error twice.

    // --- What the order actually contains (TASK-425) --------------------------
    // The add-ons were on the wire and off the screen, which is why the summary
    // did not add up: they are inside `total` but were in none of the rows above
    // it. `lineTotal` deliberately EXCLUDES them (order-item.entity.ts), so the
    // sub-row says so rather than letting the operator add the column up wrong.
    addonsTotal: "Додаткові послуги",
    addonsHint:
      "Додаткові послуги не входять у суму позиції — вони підсумовані окремо в блоці «Підсумок».",
    // A discount an operator cannot name is one they cannot explain on the phone.
    discountWithCode: (code: string) => `Знижка (${code})`,
    // Whether there is an account behind this order. The operator's first
    // question: a guest has no order history and no login to look them up by.
    customerTypeAccount: "Акаунт",
    customerTypeGuest: "Гість",
    colCustomerType: "Тип клієнта",

    // --- Queue filters (TASK-425) ---------------------------------------------
    filterPaymentStatusAria: "Фільтр за статусом оплати",
    allPaymentStatuses: "Будь-яка оплата",
    filterPaymentMethodAria: "Фільтр за способом оплати",
    allPaymentMethods: "Будь-який спосіб оплати",
    paymentMethodOnDelivery: "Післяплата",
    paymentMethodOnline: "Картка онлайн",
    paymentMethodInstallments: "Частинами",
    // R2: admin-only method (phone orders) — the storefront never offers it.
    paymentMethodBankTransfer: "Переказ на рахунок ФОП",
    // No number in this label, on purpose: the threshold lives in ONE place
    // (the API's PENDING_STALE_HOURS, shared with the dashboard tile). A «понад
    // 48 год» written here would be a second copy of it, and the day it moves
    // this label is the one that lies.
    overdueChip: "Чекають занадто довго",
    overdueChipAria:
      "Показати лише замовлення, які надто довго чекають підтвердження",

    // --- Похідні мітки (TASK-470 / 471 / 472, рішення власника B-1) -----------
    // П'ять міток, жодної нової колонки: кожна — речення про поля, які вже є.
    // Мітка, яку доводиться підтримувати окремим записом, рано чи пізно
    // розійдеться з фактом — тому всі обчислюються на читанні.
    //
    // Жодна з них нічого не блокує: це сигнал оператору, а не заборона.
    markDebt: (amount: string) => `Борг ${amount}`,
    // R2 (TASK-1968): той самий баланс із журналу, але з іншого боку — магазин
    // винен покупцю (повернений товар ще не виплачено або переплата).
    markOwedToCustomer: (amount: string) => `Винні покупцю ${amount}`,
    // Хвилини, а не час: оператор питає «скільки ще чекати», а не «коли спливе».
    // Число живе рівно стільки, скільки живе відрендерений рядок.
    markAwaitingPayment: (minutes: number) => `Очікує оплати · ${minutes} хв`,
    markReservationExpired: "Резерв сплив",
    // «з N» — вартість поверненого товару («до повернення» заявок), не сума
    // замовлення (R2, TASK-1968; AD-RET-17).
    markPartiallyRefunded: (refunded: string, credit: string) =>
      `Частково повернуто ${refunded} з ${credit}`,
    // Повернення без заявки (скасоване замовлення, переплата) — без «з N».
    markRefunded: (amount: string) => `Повернуто ${amount}`,
    // На РЯДКУ позиції, не на замовленні: недоступна конкретна позиція, і саме
    // про неї оператор телефонує покупцеві. Автоматичного листа немає навмисно
    // (B-1 п.3) — вибір «замінити / повернути гроші / зачекати» робить людина.
    markItemUnavailable: "Позиція недоступна",
    markItemUnavailableHint:
      // TASK-627: «втратило резерв» буває лише в режимі ORDER_RESERVATION_EXPIRY=release —
      // час на оплату сплив, товар повернуто в продаж, а замовлення лишилось відкритим.
      "Товару цієї позиції більше немає в продажу — знято з публікації, видалено, перепродано або час на оплату сплив і товар повернуто в продаж, а замовлення лишилось відкритим. Якщо покупець оплатить, система спробує зарезервувати товар знову; якщо товару вже немає — оплата зарахується, а мітка лишиться. Зв'яжіться з покупцем і запропонуйте заміну, повернення коштів або очікування постачання.",

    // Фільтри-перемикачі під ті самі мітки. Перемикачі, а не пункти списку:
    // жодна з цих умов не є значенням однієї колонки — це предикати сервера, і
    // оператор законно вмикає два одразу.
    debtChip: "Борг",
    debtChipAria:
      "Показати лише отримані покупцем замовлення, за які не розрахувалися",
    // НЕ «Очікує оплати»: рівно так підписаний бейдж статусу оплати PENDING, а
    // він стоїть на кожному неоплаченому замовленні, включно з післяплатою.
    // Однаково названий фільтр читався б як «показати всі неоплачені» — тобто
    // як зовсім інша вибірка.
    awaitingPaymentChip: "Вікно оплати",
    awaitingPaymentChipAria:
      "Показати лише карткові замовлення, у яких ще триває час на оплату",
    reservationExpiredChip: "Резерв сплив",
    reservationExpiredChipAria:
      "Показати лише карткові замовлення, у яких час на оплату вичерпано",
    unavailableItemsChip: "Недоступні позиції",
    unavailableItemsChipAria:
      "Показати лише замовлення, у яких є позиція, якої більше немає в продажу",
    // TASK-352: ціль плитки «Оплачено після скасування» на дашборді.
    paidAfterCancelChip: "Оплачено після скасування",
    paidAfterCancelChipAria:
      "Показати лише скасовані замовлення, оплата за якими надійшла після скасування",

    // --- CSV export (TASK-425) ------------------------------------------------
    exportSuccess: (count: number) => `Експортовано ${count} замовл. у CSV.`,
    // Sticky (it goes through toast.error) because an incomplete file that looks
    // complete is the one failure the operator must not scroll past. The count
    // comes from the file itself and the total from the list's own meta — the
    // server's row cap is never restated here.
    exportTruncated: (exported: number, total: number) =>
      `Експортовано лише ${exported} із ${total} замовл. — файл обмежено. Звузьте фільтри (дата, статус), щоб отримати решту.`,
    exportError: "Не вдалося сформувати CSV. Спробуйте ще раз.",
    // The server builds the file — the «Колонки» choice does not reach it.
    exportFootnote:
      "Файл формує сервер: усі поля замовлень за поточними фільтрами, зокрема приховані колонки.",

    // --- Без права `orders:write` (TASK-715) ----------------------------------
    // Кнопок зміни немає зовсім; `/orders/new`, набраний руками, дає одну
    // відмову замість форми, що впаде 403 на «Створити».
    createForbidden: "У вас немає права створювати замовлення.",
    createForbiddenHint:
      "Попросіть власника додати право «Змінювати статуси та ТТН» у розділі «Співробітники» — на картці співробітника.",
    // ТТН і внутрішні нотатки без права редагування показуються текстом.
    detailsValueEmpty: "Не вказано",

    // --- Заявки на повернення на картці замовлення (TASK-724) -----------------
    // Заголовок секції — `returnsForOrder`; тут лише стани списку.
    returnsForOrderEmpty: "Заявок на повернення по цьому замовленню немає.",
    returnsForOrderLoadError: "Не вдалося завантажити заявки на повернення.",
    returnsForOrderRequestedAt: (date: string) => `подано ${date}`,

    // --- Спроби оплати й повернення коштів (TASK-371) -------------------------
    // Картка платежу на замовленні: кожна спроба LiqPay і кнопка повернення на
    // успішній. 202 від сервера означає лише «запит надіслано» — статус оплати
    // змінює колбек LiqPay, тому жоден бейдж після кліку не перемикається.
    paymentAttemptsHeading: "Спроби оплати",
    paymentAttemptsLoading: "Завантажуємо спроби оплати…",
    paymentAttemptsLoadError: "Не вдалося завантажити спроби оплати.",
    paymentAttemptsEmpty:
      "Спроб онлайн-оплати ще не було — покупець не відкривав сторінку LiqPay.",
    paymentAttemptProviderId: "Ідентифікатор LiqPay",
    paymentAttemptFailure: "Причина відмови",
    paymentAttemptSettledAt: "Завершено",
    paymentAttemptCreatedAt: "Відкрито",
    paymentAttemptStatus: {
      PENDING: "Очікує",
      SUCCEEDED: "Успішна",
      FAILED: "Відхилена",
      EXPIRED: "Прострочена",
      REFUNDED: "Повернено",
    },

    // --- Список як реєстр (хвиля 198, TASK-1045, OrdersProposal П1–П8) -------
    itemForms: ["замовлення", "замовлення", "замовлень"],
    summaryFound: "Знайдено",
    viewDefault: "Усі замовлення",
    colNumber: "№",
    colItemsShort: "Поз.",
    colDelivery: "Доставка",
    colEmail: "Email",
    colCity: "Місто",
    colUpdated: "Оновлено",
    colPaymentMethod: "Спосіб оплати",
    ttnValue: (number: string) => `ТТН ${number}`,
    // Лише на підтвердженому й «в обробці»: саме тоді ТТН уже мала б бути.
    ttnMissing: "ТТН не вказано",
    rowOpen: "Відкрити",
    rowOpenNewTab: "Відкрити в новій вкладці",
    rowCopyNumber: "Скопіювати номер",
    rowCopyTtn: "Скопіювати ТТН",
    rowChangeStatus: "Змінити статус…",
    copiedNumber: (number: string) => `Номер ${number} скопійовано.`,
    copiedTtn: "ТТН скопійовано.",
    copyFailed:
      "Не вдалося скопіювати — браузер не дав доступу до буфера обміну.",
    sortCreatedDesc: "створено, нові зверху",
    sortCreatedAsc: "створено, старі зверху",
    sortTotalDesc: "сума, більші зверху",
    sortTotalAsc: "сума, менші зверху",
    sortStatusAsc: "статус, від нових до завершених",
    sortStatusDesc: "статус, від завершених до нових",
    // «Фільтри»
    filterPeriod: "Період (створено)",
    periodToday: "Сьогодні",
    periodYesterday: "Вчора",
    period7Days: "7 днів",
    period30Days: "30 днів",
    periodMonth: "Цей місяць",
    periodCustom: "Свій період",
    filterOrderStatus: "Статус замовлення",
    filterPayment: "Оплата",
    filterSignals: "Сигнали",
    filtersApply: "Показати замовлення",
    filtersApplyCount: (countLabel: string) => `Показати ${countLabel}`,
    chipPeriod: (range: string) => `Період: ${range}`,
    periodSince: (date: string) => `з ${date}`,
    periodUntil: (date: string) => `до ${date}`,
    chipStatus: (labels: string) => `Статус: ${labels}`,
    chipPaymentStatus: (label: string) => `Оплата: ${label}`,
    chipPaymentMethod: (label: string) => `Спосіб оплати: ${label}`,
    // Ціль плитки «Очікують оплати» на дашборді (TASK-248) — досі жила лише в
    // URL, тепер її видно чипом і можна зняти.
    unpaidInTransitChip: "Неоплачені в роботі",
    unpaidInTransitChipAria:
      "Показати лише активні замовлення, гроші за які ще не надійшли",

    // --- Картка замовлення (хвиля 198, TASK-1046, OrdersProposal К1–К4) -------
    stepsAria: "Шлях замовлення",
    itemsHeading: "Позиції",
    moreActionsAria: "Інші дії",
    accessLinkAction: "Посилання для покупця…",
    deliveryMethodLabels: {
      NOVA_POSHTA: "Нова Пошта",
      PICKUP: "Самовивіз",
      COURIER: "Курʼєр",
      OTHER: "Інша доставка",
    },
    trackOnNp: "Відстежити на сайті НП ↗",
    // Під полем ТТН, після правила: скільки цифр зараз.
    trackingNumberDigitsNow: (count: number) => `Зараз ${count}.`,

    // --- Спосіб доставки в реєстрі й картці (план 184 U, TASK-648,
    // макети ДН-1.11…1.13). Апостроф адмінки — ʼ (U+02BC).
    filterDelivery: "Спосіб доставки",
    filterDeliveryAria: "Фільтр за способом доставки",
    deliveryFilterLabels: {
      NOVA_POSHTA: "Нова Пошта",
      PICKUP: "Самовивіз",
      COURIER: "Курʼєр по місту",
      OTHER: "Інша доставка",
    },
    chipDelivery: (labels: string) => `Доставка: ${labels}`,
    // Назва точки відома лише з правом «Доставка» (settings:delivery).
    chipPickupPoint: (name: string) => `Точка: ${name}`,
    chipPickupPointUnknown: "Точка самовивозу",
    // Рядок під способом у колонці «Доставка».
    deliveryFreeShort: "безкоштовно",
    deliveryFreeFromShort: (threshold: string) =>
      `безкоштовно (від ${threshold})`,
    deliveryCostToQuote: "Уточнити вартість доставки",
    // Блок «Доставка» в картці (ДН-1.13).
    deliveryHeading: "Доставка",
    deliveryRecipient: "Отримувач",
    deliveryWhere: "Куди",
    deliveryPoint: "Точка",
    deliveryAddress: "Адреса",
    deliveryHours: "Години",
    deliveryCost: "Вартість",
    deliveryBuyerWrote: "Що вказав покупець",
    deliveryCostNp: (amount: string) => `${amount} — за тарифом НП`,
    deliveryFree: "Безкоштовно",
    deliveryFreeFrom: (threshold: string) => `Безкоштовно (від ${threshold})`,
    deliveryCostNotCalculated: "не розрахована",
    deliveryPickupHint:
      "Назва й адреса — знімок на момент замовлення: якщо точку потім перейменують чи видалять, тут лишиться те, що бачив покупець. ТТН не потрібна.",
    deliveryOtherWarning:
      "Вартість доставки треба уточнити: зателефонуйте покупцю, погодьте перевізника та суму й внесіть її через «Змінити доставку й контакти» — вона додасться до «Разом». Покупець оплачує при отриманні.",

    // --- Заявки на повернення в картці замовлення (TASK-1962, B-12 §1) --------
    // Позиції заявки з кількістю — щоб не відкривати кожну заявку окремо.
    returnsForOrderItemsAria: (number: string) => `Позиції заявки ${number}`,
    returnsForOrderLine: (name: string, quantity: number) =>
      `${name} × ${quantity}`,

    // --- Доставка наявного замовлення (TASK-1973 / 1806 / AD-ORD-86) ---------
    // Рядок рев'ю чужої версії (TASK-1972) для способу доставки.
    deliveryMethodLabel: "Спосіб доставки",
    deliveryOtherCostHint:
      "Сума, узгоджена з покупцем, додається до «Разом»; борг перерахується.",
    // TASK-1979: посилання на карту пункту самовивозу.
    deliveryPickupMap: "Відкрити на карті ↗",
    deliveryPickupMapAria: (name: string) =>
      `Відкрити «${name}» на карті (нова вкладка)`,

    // TASK-2395: фільтр-перемикач поруч із «Борг» — замовлення з від'ємним
    // балансом (переплата або не повернуті гроші), будь-якого статусу.
    owedToCustomerChip: "Винні покупцю",
    owedToCustomerChipAria:
      "Показати лише замовлення, за якими магазин винен покупцю гроші — переплата або ще не повернута сума",
    // --- «Створити копію» (TASK-2048, B-12 тема 7) ---------------------------
    copyAction: "Створити копію",
    // Посилання в шапці картки: копія ← оригінал, оригінал → копії.
    copyOf: "Копія",
    replacedBy: "Замінено на",
    copiesLabel: "Копії:",
    // --- «Посилку повернуто на склад» (TASK-2575) ----------------------------
    // Скасоване ПІСЛЯ відправки замовлення: покупець не забрав посилку, вона
    // повернулася — залишок додається назад один раз, руками оператора.
    parcelReturnAction: "Посилку повернуто на склад",
    parcelReturnConfirmTitle: "Посилку повернуто на склад?",
    parcelReturnConfirmDescription:
      "Залишок цих позицій буде повернуто на склад — один раз, повторно цього зробити не можна:",
    parcelReturnLine: (name: string, quantity: number) =>
      `${name} × ${quantity}`,
    parcelReturnConfirm: "Повернути залишок",
    parcelReturnDone: "Залишок повернуто на склад",
    parcelReturnFailed: "Не вдалося повернути залишок на склад",
    parcelReturnAlready: "Залишок цієї посилки вже повернуто на склад.",
    parcelReturnNotShipped:
      "Замовлення скасовано до відправки — залишок уже повернуто автоматично.",
    parcelReturnHasReturn:
      "Для цього замовлення є заявка на повернення — поверніть залишок через неї.",
    // --- Нова Пошта оплачується у відділенні (TASK-2054, B-13) ---------------
    // Отримувач платить НП за її тарифом; оцінка — лише орієнтир, у «Разом»
    // її немає, накладений платіж — лише товари.
    deliveryCostNpEstimate: (amount: string) =>
      `≈ ${amount} — за тарифом НП, оплата у відділенні (не входить у суму)`,
    deliveryCostNpAtBranch: "За тарифом НП, оплата у відділенні",
    deliveryNpWaybillHint: (codAmount: string) =>
      `Для ТТН: платник доставки — отримувач, накладений платіж — ${codAmount} (лише товари)`,
    // --- Нова вартість доставки оплаченого замовлення (TASK-2375) ------------
    // Гроші вже надходили: нова сума рухає баланс — спершу питаємо, а
    // змінити її може лише той, хто має право коригувати оплати.
    balanceChangeConfirmTitle:
      "Змінити вартість доставки оплаченого замовлення?",
    balanceChangeTotal: (before: string, after: string) =>
      `Сума замовлення: ${before} → ${after}`,
    balanceChangeDebtGrows: (delta: string, after: string) =>
      `Борг покупця зросте на ${delta} — стане ${after}`,
    balanceChangeDebtShrinks: (delta: string, after: string) =>
      `Борг покупця зменшиться на ${delta} — стане ${after}`,
    balanceChangeOwed: (amount: string) => `Будемо винні покупцю ${amount}`,
    balanceChangeSettled:
      "Баланс зійдеться: покупець нічого не винен і ми нічого не винні",
    balanceChangeConfirm: "Змінити вартість",
    // Назва права — як у каталозі прав (permission.catalog.ts, payments:correct).
    priceChangeForbidden:
      "Змінити вартість доставки оплаченого замовлення може лише співробітник із правом «Сторнувати й анулювати записи оплати»",
    // --- «Відмова / не забрав» (TASK-2050) ------------------------------------
    // Відправлене замовлення, яке покупець не отримав: відмовився у відділенні
    // або не прийшов. Замовлення скасовується одразу, а залишок повертає вже
    // «Посилку повернуто на склад» (TASK-2575) — коли посилка фізично приїде.
    parcelRefusalAction: "Відмова / не забрав",
    parcelRefusalTitle: "Покупець не отримав посилку",
    parcelRefusalDescription:
      "Замовлення буде скасовано. Залишок зараз на склад НЕ повертається — посилка ще їде назад: коли вона прийде, натисніть «Посилку повернуто на склад». Гроші, які покупець уже сплатив, з'являться на замовленні як «Винні покупцю».",
    parcelRefusalReasonLegend: "Що сталося",
    parcelRefusalReasonLabels: {
      REFUSED_AT_PICKUP: "Відмовився при отриманні",
      NOT_PICKED_UP: "Не забрав у відділенні",
    },
    parcelRefusalReasonRequired: "Оберіть, що сталося з посилкою",
    parcelRefusalNoteLabel: "Примітка (необов'язково)",
    parcelRefusalNoteHint:
      "Запишіть тут, скільки коштувала доставка в обидва боки. Напр.: доставка туди й назад — 180 ₴",
    parcelRefusalSubmit: "Записати відмову",
    parcelRefusalDone:
      "Відмову записано: замовлення скасовано, посилка їде назад",
    parcelRefusalFailed: "Не вдалося записати відмову. Спробуйте ще раз.",
    parcelRefusalNotShipped:
      "Замовлення вже не у статусі «Відправлено» — відмову записати не можна. Картку оновлено.",
    // Картка скасованого через відмову замовлення: позначка, поки посилка в
    // дорозі (зникає, коли залишок повернуто), і причина з приміткою.
    parcelReturningChip: "Посилка їде назад",
    parcelRefusalFactsAria: "Відмова від посилки",
    parcelRefusalReasonTerm: "Причина відмови:",
    parcelRefusalNoteTerm: "Примітка:",
    // TASK-2051: заголовок вкладки, поки картка не завантажилась — сервер не
    // знає номера замовлення, лише його id.
    metaTitleDetailPending: "Замовлення — Адмін",
  },

  reviews: {
    metaTitle: "Відгуки — Адмін",
    heading: "Модерація відгуків",
    filterStatusAria: "Фільтр за статусом",
    filterPending: "На розгляді",
    filterApproved: "Опубліковані",
    // TASK-446: «Відхилено» is a state a row now KEEPS. Rejecting used to delete
    // the row, so there was nothing to list and no third tab to offer; now the
    // rejected text stays, the rating goes on counting, and a moderator who wants
    // to change their mind needs an address to find it at.
    filterRejected: "Відхилені",
    colProduct: "Товар",
    colAuthor: "Автор",
    colRating: "Оцінка",
    colComment: "Коментар",
    colDate: "Надіслано",
    // Wave 198 (TASK-1057): a rating left without any text says so in words —
    // a bare «—» read as a row that failed to load.
    noComment: "Лише оцінка, без тексту",
    approve: "Схвалити",
    // TASK-446: the button says TEXT because only the text is withdrawn. The old
    // «Відхилити» described a hard delete that took the rating out of the
    // product's average with it — an operator who still reads it that way will
    // reject a one-star review believing the score recovers, and it will not.
    reject: "Відхилити текст",
    loadError: "Не вдалося завантажити відгуки. Спробуйте ще раз.",
    approveSuccess: "Відгук схвалено.",
    rejectSuccess: "Текст відгуку знято з сайту. Оцінка й далі враховується.",
    actionError: "Не вдалося виконати дію. Спробуйте ще раз.",
    ratingAria: (rating: number) => `${rating} з 5 зірок`,
    // TASK-276: names the card-mode row group for screen readers.
    rowAria: (product: string, author: string) =>
      `Відгук на «${product}» від ${author}`,
    // Bulk moderation over the on-screen selection (TASK-356).
    bulk: {
      // «…» since wave 198: BOTH bulk verdicts now ask first (TASK-1057).
      approve: (count: number) => `Схвалити (${count})…`,
      reject: (count: number) => `Відхилити текст (${count})…`,
      // TASK-446: this prompt used to warn about a permanent loss. It no longer
      // happens — the row stays, the rating goes on counting, and the author can
      // rewrite the text from the storefront. The prompt still asks, because the
      // texts do leave the site and the count is worth seeing before they do; it
      // now describes what the action actually costs instead of scaring the
      // operator away from a reversible one.
      rejectConfirm: (count: number) =>
        `Зняти текст із ${count} відг.? Тексти зникнуть із сайту, оцінки й далі враховуватимуться в рейтингу, а автори зможуть переписати свій відгук.`,
      announceSaving: (count: number) => `Обробка ${count} відг.…`,
      announceApproved: (count: number) => `Схвалено відгуків: ${count}`,
      announceRejected: (count: number) => `Відхилено текстів: ${count}`,
      announceFailed: "Не вдалося виконати масову дію",
      // Wave 198 (TASK-1057, ReviewsProposal В6): approving publishes texts and
      // lets ratings into the score, so it asks too — with its own words.
      approveConfirmTitle: (countLabel: string) =>
        `Опублікувати ${countLabel}?`,
      approveConfirm:
        "Тексти з’являться на сторінках товарів, а оцінки ввійдуть у рейтинг. Скасувати можна, відхиливши текст пізніше.",
      approveConfirmLabel: (count: number) => `Опублікувати ${count}`,
      // «Відхилити текст 3 відгуків?» — the noun in the genitive.
      rejectConfirmTitle: (countLabel: string) =>
        `Відхилити текст ${countLabel}?`,
      genitiveForms: ["відгуку", "відгуків", "відгуків"],
      idleHint:
        "Виберіть відгуки, щоб схвалити чи відхилити текст кількох одразу",
    },

    // Free-text search (TASK-423). The queue had none at all, so triaging a
    // backlog meant paging through it, and "what did this customer write about
    // that product?" was a question this screen could not answer.
    searchPlaceholder: "Пошук за текстом, автором або товаром…",
    searchAria: "Пошук відгуків",

    // TASK-430: the queue showed a product NAME and nothing else, and this
    // catalogue has several positions per name (the same case in four colours), so
    // a moderator could not tell which one a complaint was about — nor look it up,
    // because the SKU is the key the catalogue is searched by.
    noSku: "без артикулу",
    productLinkAria: (product: string) => `Відкрити картку товару «${product}»`,

    // --- The shop's public reply (TASK-446, permission `reviews:write`) --------
    //
    // A separate permission from moderating, and the copy has to earn it: the
    // moderator decides what stays on the site, the person answering SPEAKS as
    // the shop under their own name to every visitor. The dialog says "публічна"
    // in as many words because nothing else on this screen is.
    replyAction: "Відповісти",
    replyEditAction: "Змінити відповідь",
    replyBadge: "Є відповідь магазину",
    replyTitle: "Відповідь магазину",
    replyDescription: (product: string) =>
      `Публічна відповідь під відгуком на «${product}». Її бачать усі відвідувачі сайту.`,
    replyReviewLabel: "Відгук покупця",
    replyLabel: "Текст відповіді",
    replyPlaceholder: "Дякуємо за відгук! …",
    replySubmit: "Опублікувати відповідь",
    // Upsert, not append: a second answer REPLACES the first. Said before the
    // operator types, not after they lose the old one.
    replyReplaceNote:
      "Магазин уже відповідав на цей відгук. Збереження замінить попередню відповідь.",
    replySuccess: "Відповідь опубліковано.",
    replyError: "Не вдалося зберегти відповідь. Спробуйте ще раз.",

    // --- Withdrawing one account's whole contribution (TASK-446) --------------
    //
    // The one action on this screen whose blast radius is not the row it sits in:
    // it takes every rating and every text that account ever left, on every
    // product. The copy has to say "ВСІ" and "на всіх товарах" out loud, because
    // the button lives in a row about one product and everything around it reads
    // as being about that one review.
    hideAuthorAction: "Приховати всі оцінки автора",
    unhideAuthorAction: "Повернути оцінки автора",
    hideAuthorTitle: "Приховати весь внесок автора?",
    hideAuthorDescription: (author: string) =>
      `Приховає ВСІ відгуки та оцінки акаунта ${author} — на всіх товарах, а не лише на цьому. Тексти зникнуть із сайту, а оцінки перестануть враховуватися в рейтингах.`,
    hideAuthorConfirm: "Приховати все",
    hideAuthorSuccess: (count: number) => `Приховано відгуків автора: ${count}`,
    hideAuthorError: "Не вдалося приховати відгуки автора. Спробуйте ще раз.",
    unhideAuthorTitle: "Повернути внесок автора?",
    // The email gate is re-asked on restore (`ReviewService.unhideAuthor`), so
    // this promise is deliberately conditional — an un-ban is not a shortcut to a
    // counting rating for an address nobody has confirmed.
    unhideAuthorDescription: (author: string) =>
      `Поверне всі відгуки акаунта ${author} на сайт. Оцінки знову враховуватимуться в рейтингах лише якщо пошту цього акаунта підтверджено.`,
    unhideAuthorConfirm: "Повернути все",
    unhideAuthorSuccess: (count: number) =>
      `Повернуто відгуків автора: ${count}`,
    unhideAuthorError: "Не вдалося повернути відгуки автора. Спробуйте ще раз.",
    // Since TASK-1004 only the unconfirmed-email gate reaches this badge: a
    // withdrawn author's row names its lever from `hiddenReason` (the keys
    // below). A row with no `hiddenReason` whose `ratingVisible` is still false
    // is held back by the email alone, and there the effect is the whole truth.
    ratingNotCounted: "Оцінка не враховується",

    // --- Why a row is withdrawn, from the server (TASK-1004, API TASK-596/599) --
    // `hiddenReason` names the lever that put the author's contribution down, so
    // the badge says WHO did it instead of inferring it from `ratingVisible` —
    // and each lever is lifted by a different hand (a moderator, an un-ban,
    // nobody), which is exactly what the operator needs to know before acting.
    hiddenByModerator: "Приховано модератором",
    hiddenByBan: "Автора заблоковано",
    hiddenByDeletion: "Акаунт видалено",
    // The review-author visibility filter (`?visibility=`, API default `visible`).
    // Without it the withdrawn rows — and so the «повернути» button — were
    // unreachable from the queue.
    filterVisibilityAria: "Фільтр за видимістю автора",
    filterVisibilityVisible: "Лише видимі",
    filterVisibilityHidden: "Приховані",
    filterVisibilityAll: "Видимі й приховані",
    // `?status=all` — every text verdict plus ratings without text (TASK-601).
    filterAll: "Усі",
    // Deep-link narrowing from the dashboard's rating-abuse card (TASK-601):
    // removable chips, since no control on this screen sets them.
    productChip: (product: string) => `Товар: ${product}`,
    ipChip: (ip: string) => `IP: ${ip}`,

    // ── Wave 198 (TASK-1057, ReviewsProposal В1–В10) ─────────────────────────
    // Quick views replace the two selects; the selects' labels live on as the
    // filter sheet's pills.
    viewAbuse: "Сигнали накрутки",
    viewHiddenAuthors: "Приховані автори",
    viewDefault: "Стандартний",
    itemForms: ["відгук", "відгуки", "відгуків"],
    summaryFound: "Знайдено",
    // The API lists newest first, always (no sort parameter yet).
    sortCreatedDesc: "надіслано, нові зверху",
    colStatus: "Статус",
    statusPending: "На розгляді",
    statusApproved: "Опубліковано",
    statusRejected: "Текст відхилено",
    statusHidden: "Приховано",
    bought: "купував",
    notBought: "не купував",
    hideAuthorMenu: "Приховати всі оцінки автора…",
    unhideAuthorMenu: "Повернути оцінки автора…",
    filtersApply: "Показати відгуки",
    filterStatusTitle: "Статус тексту",
    filterAuthorsTitle: "Автори",
    chipStatus: (label: string) => `Статус: ${label}`,
    chipAuthors: (label: string) => `Автори: ${label}`,
    // The reply dialog (В8): the 1000-character limit, counted as you type.
    replyHint: "Відповідь з'явиться під відгуком одразу після публікації.",
    replyCounter: (length: number, max: number) => `${length} / ${max}`,
    // TASK-1984: the DTO's `@IsNotEmpty` / `@MaxLength(1000)`, under the field.
    replyRequired: "Напишіть відповідь — порожню опублікувати не можна.",
    replyTooLong: (max: number) =>
      `Відповідь має містити не більше ${max} символів`,
    // «Сигнали накрутки» (В3, TASK-1004): the explanation card over the series
    // the dashboard links to. Counted from the rows the API returned.
    abuseTitleProduct: (count: string, span: string, product: string) =>
      `Схоже на накрутку: ${count} за ${span} на «${product}»`,
    abuseTitleIp: (count: string, span: string, ip: string) =>
      `Схоже на накрутку: ${count} за ${span} з адреси ${ip}`,
    abuseRatingForms: ["оцінка", "оцінки", "оцінок"],
    abuseLowRatingForms: ["низька оцінка", "низькі оцінки", "низьких оцінок"],
    dayForms: ["день", "дні", "днів"],
    abuseSuspects: (count: number, total: number) =>
      `${count} з ${total} — від акаунтів без покупки й без тексту.`,
    abuseAdvice:
      "Перевірте авторів і, якщо це накрутка, приховайте їхні оцінки через «⋯».",
    abuseNext: (index: number, total: number) =>
      `Наступний сигнал (${index} з ${total})`,
    // Empty texts, one per view (В9).
    emptyPendingTitle: "Усе розглянуто",
    emptyPending:
      "Нових відгуків на модерацію немає. Щойно покупець залишить відгук, він з'явиться тут, а в меню — лічильник.",
    emptyApproved: "Опублікованих відгуків ще немає.",
    emptyRejected: "Відхилених відгуків немає.",
    emptyAbuse: "За цим сигналом відгуків не знайдено.",
    emptyHiddenAuthors: "Прихованих авторів немає.",
    emptyAll: "Відгуків ще немає.",
    // TASK-2673
    toastStatusStale:
      "Відгук щойно змінив інший співробітник — список оновлено",
  },

  // --- Contact messages (TASK-177) --------------------------------------------
  messages: {
    metaTitle: "Повідомлення — Адмін",
    heading: "Вхідні повідомлення",
    filterAll: "Усі",
    filterNew: "Нові",
    filterRead: "Прочитані",
    colName: "Відправник",
    colTopic: "Тема",
    colMessage: "Повідомлення",
    colStatus: "Статус",
    colDate: "Отримано",
    // TASK-276: names the card-mode row group for screen readers.
    rowAria: (name: string) => `Повідомлення від ${name}`,
    statusNew: "Нове",
    statusRead: "Прочитане",
    statusArchived: "В архіві",
    noTopic: "—",
    empty: "Немає повідомлень.",
    loadError: "Не вдалося завантажити повідомлення. Спробуйте ще раз.",
    unreadBadgeAria: (n: number) => `${n} непрочитаних повідомлень`,
    // Detail dialog
    open: "Відкрити",
    detailTitle: "Повідомлення",
    fieldEmail: "Email",
    fieldOrderRef: "Замовлення",
    fieldAdminNote: "Внутрішня примітка",
    adminNotePlaceholder: "Примітка для команди (не бачить клієнт)…",
    // TASK-1984: the DTO's `@MaxLength(2000)`, under the note.
    adminNoteTooLong: (max: number) =>
      `Примітка має містити не більше ${max} символів`,
    markRead: "Позначити прочитаним",
    markArchived: "В архів",
    markNew: "Повернути в нові",
    saveNote: "Зберегти примітку",
    updateSuccess: "Повідомлення оновлено.",
    updateError: "Не вдалося оновити повідомлення. Спробуйте ще раз.",
    // IN_PROGRESS status + inbox→profile link (TASK-256)
    filterInProgress: "В роботі",
    statusInProgress: "В роботі",
    markInProgress: "Взяти в роботу",
    viewProfile: "Профіль клієнта",

    // Bulk status change over the on-screen selection (TASK-354).
    //
    // Only three of the four statuses are offered. "Повернути в нові" is
    // per-row only: it is an undo for one mis-click, and in bulk it would push
    // conversations back into the unread badge that someone has already worked.
    bulk: {
      markInProgress: (count: number) => `В роботу (${count})`,
      markRead: (count: number) => `Прочитано (${count})`,
      markArchived: (count: number) => `В архів (${count})`,
      announceSaving: (count: number) => `Оновлення ${count} повідомл.…`,
      announceDone: (count: number) => `Оновлено повідомлень: ${count}`,
      announceFailed: "Не вдалося виконати масову дію",
      // TASK-2539: «Скасувати останню масову дію» — each message goes back to
      // its OWN previous status (a NEW one becomes NEW again).
      toastUpdated: (label: string) => `Змінено статус: ${label}.`,
      announceUndoAvailable: (count: number, undoLabel: string) =>
        `Готово, змінено повідомлень: ${count}. Щоб повернути, як було, скористайтеся кнопкою «${undoLabel}».`,
      announceUndoing: (count: number) => `Повернення ${count} повідомл.…`,
      announceUndone: (count: number) =>
        `Масову дію скасовано, повернуто повідомлень: ${count}`,
      announceUndoFailed:
        "Не вдалося скасувати масову дію повністю. Спробуйте ще раз.",
    },

    // Free-text search (TASK-423). A customer's second message lands weeks after
    // the first, and without this the only way to find what we already told them
    // was to page through the archive.
    searchPlaceholder: "Імʼя, пошта, телефон, тема або текст…",
    searchAria: "Пошук повідомлень",

    // TASK-761: звернення, що спрацювали на поле-пастку для ботів. Не входять
    // у «Усі» й у лічильник непрочитаних; видно лише за цим фільтром — щоб
    // хибне спрацювання (менеджер паролів заповнив пастку) можна було помітити.
    filterSpam: "Спам",
    statusSpam: "Спам",

    // ── Wave 198 (TASK-1060, TASK-734, MessagesProposal З1–З9) ───────────────
    // The registry: views over the same `?status=`, the summary, the sort line.
    viewArchived: "Архів",
    viewDefault: "Стандартний",
    itemForms: ["повідомлення", "повідомлення", "повідомлень"],
    summaryFound: "Знайдено",
    summaryNew: "нове",
    sortCreatedDesc: "отримано, нові зверху",
    sortCreatedAsc: "отримано, старі зверху",
    sortNameAsc: "відправник, А→Я",
    sortNameDesc: "відправник, Я→А",
    sortStatusAsc: "статус, нові спершу",
    sortStatusDesc: "статус, архів спершу",
    colOrder: "Замовлення",
    orderLinkAria: (number: string) => `Знайти замовлення ${number}`,
    // Topic keys of the storefront's contact form, in words.
    topicOrder: "Замовлення",
    topicDelivery: "Доставка",
    topicWarranty: "Гарантія та сервіс",
    topicReturn: "Повернення",
    topicOther: "Інше",
    bulkIdleHint:
      "Виберіть повідомлення, щоб узяти в роботу, позначити прочитаними чи перенести в архів кілька одразу",
    // TASK-1011: without `messages:write` the inbox is read-only, and says so.
    readOnly:
      "Лише перегляд. Брати в роботу, змінювати статус і писати примітки може співробітник із правом «Опрацьовувати звернення».",
    // TASK-761: the «Спам» view explains itself (З4).
    spamTitle: "Сюди потрапляє те, що форма визнала ботом",
    spamText:
      "Спрацювало приховане поле-пастка. Інколи його заповнює менеджер паролів справжнього клієнта — прочитайте й, якщо це людина, поверніть звернення в нові.",
    // Empty texts, one per view.
    emptyNew: "Нових повідомлень немає.",
    emptyInProgress: "У роботі нічого немає.",
    emptyRead: "Прочитаних повідомлень немає.",
    emptyArchived: "В архіві порожньо.",
    emptySpam: "У спамі порожньо.",
    // The side panel (З5–З8) — what exists today: the customer's message, its
    // source, the status and the one internal note.
    statusMenu: (label: string) => `Статус: ${label}`,
    sourceForm: "форма на сайті",
    noteHidden: "клієнт не бачить",
    noteHint: "Бачить лише команда. Клієнту не надсилається.",
    // TASK-2537: a status change from the list refused as stale (409).
    rowStatusStale:
      "Звернення щойно змінив інший співробітник — список оновлено",
  },

  orderStatus: {
    noTransitions: "Немає доступних переходів",
    toastUpdated: (s: string) => `Статус замовлення змінено на ${s}`,
    toastFailed: "Не вдалося оновити статус замовлення",

    // --- Payment status names (TASK-431) --------------------------------------
    // The single place each payment status is worded. `status-label.ts` reads
    // them; nothing spells them twice.
    paymentLabels: {
      PENDING: "Очікує оплати",
      // R2 (TASK-2047): part of the total has come in — derived from the money
      // journal, never set by hand.
      PARTIALLY_PAID: "Частково оплачено",
      PAID: "Оплачено",
      FAILED: "Помилка оплати",
      // "Частково" first, because that is the word that distinguishes it from
      // the full refund at a glance in a list of badges.
      PARTIALLY_REFUNDED: "Частково повернуто",
      REFUNDED: "Кошти повернено",
    },
    // TASK-2048: the money of a cancelled original went on to its copy as
    // «Залік», not back to the customer — not «Кошти повернено».
    paymentMovedToCopy: "Оплату перенесено в копію",
    // --- Server-driven transitions (TASK-332) ---------------------------------
    transitionsLoading: "Завантаження доступних статусів…",
    transitionsLoadError:
      "Не вдалося отримати список доступних статусів. Оновіть сторінку.",
    // The select now offers exactly what the server allows, so the picker names
    // that fact — an operator who expected "Скасовано" to be there needs to know
    // it is missing on purpose, not by accident.
    transitionsHint: "Доступні лише переходи, дозволені для поточного статусу.",

    // --- Мʼяке попередження при відправці без оплати (TASK-468) ---------------
    // Рішення B-1: жорстко забороняємо лише фізично неможливе. Онлайн-замовлення
    // без підтвердженої оплати відправити МОЖНА — але свідомо, і з записом в
    // історії, щоб «чому ми це відправили» мало відповідь через місяць.
    unpaidShipTitle: "Оплату не підтверджено — відправляти?",
    unpaidShipDescription:
      "Замовлення оплачується онлайн, але оплата ще не підтверджена. " +
      "Ви можете відправити його — рішення буде записано в історію замовлення.",
    unpaidShipAmount: "До сплати",
    unpaidShipConfirm: "Все одно відправити",
    unpaidShipCancel: "Не відправляти",
    // Підпис примітки SHIPPED_UNPAID на рядку історії (TASK-788): сервер
    // ставить її сам, коли оператор відправляє онлайн-замовлення з оплатою
    // PENDING/FAILED; таймлайн показує цей рядок під переходом.
    unpaidShipHistoryNote:
      "Відправлено без підтвердженої онлайн-оплати — підтверджено оператором.",
    // Підпис примітки PAID_AFTER_CANCEL (TASK-619 / TASK-932): оплата прийшла,
    // коли замовлення вже скасоване; рішення за оператором.
    paidAfterCancelHistoryNote:
      "Оплата надійшла після скасування — відновіть замовлення або поверніть кошти.",

    // One string per stable 409 code from `order.errors.ts`. The client never
    // echoes a raw backend message: these codes are the contract, the wording is
    // ours (same discipline as `dict.reorderList.rejected`).
    conflict: {
      // Edge case E-11: two admins with one order open. Retrying blindly is
      // exactly what the lock exists to stop, so the remedy named is "reload".
      ORDER_STALE:
        "Хтось інший щойно змінив це замовлення, оновіть сторінку. Ваша зміна не збережена.",
      ORDER_TRANSITION_INVALID:
        "Такий перехід статусу неможливий — замовлення вже змінилося. Список статусів оновлено.",
      // Те саме правило з іншого боку (ревʼю плану 180): оживити замовлення, за
      // яким гроші вже повернуті, не можна. Формулювання називає єдину дію, що
      // працює, бо статус оплати REFUNDED не має жодного дозволеного переходу —
      // «виправте статус оплати» було б порадою в нікуди.
      ORDER_REVIVE_REFUNDED_PAYMENT:
        "Гроші за цим замовленням уже повернуті покупцеві, тож повернути його в роботу не можна. Створіть нове замовлення.",
      // Рев'ю R3 (TASK-2373): у покупця живе посилання LiqPay на поточну суму —
      // змінити вартість доставки зараз означало б, що він заплатить стару суму.
      ORDER_PAYMENT_IN_PROGRESS:
        "У покупця відкрите посилання на оплату поточної суми. Змінити вартість доставки можна, коли він оплатить або посилання спливе; контакти й адресу змінювати можна вже зараз.",
      // Рев'ю R3: доставку змінюють лише до відправки — раніше це був 409 без
      // коду, і адмінка казала «замовлення змінилося, оновіть сторінку».
      ORDER_DELIVERY_LOCKED:
        "Замовлення вже відправлене або закрите — доставку тепер не змінити.",
      // AD-ORD-51 (TASK-1966): відновлення скасованого замовлення знову займає
      // слот промокоду (TASK-771). Сервер відмовляє 409, замовлення лишається
      // скасованим. Відновити без промокоду API поки не вміє (TASK-1982), тож
      // називаємо єдину дію, що працює, — нове замовлення.
      DISCOUNT_MAX_REDEMPTIONS_REACHED:
        "Промокод цього замовлення вичерпано — його ліміт використань зайняли інші замовлення. Повернути замовлення в роботу з ним не можна, тож воно лишається скасованим. Якщо покупець згоден без знижки — створіть нове замовлення.",
      DISCOUNT_USER_LIMIT_REACHED:
        "Покупець уже використав промокод цього замовлення в іншому замовленні. Повернути це замовлення в роботу з ним не можна, тож воно лишається скасованим. Якщо покупець згоден без знижки — створіть нове замовлення.",
      DISCOUNT_NOT_FOUND:
        "Промокод цього замовлення видалено. Повернути замовлення в роботу з ним не можна, тож воно лишається скасованим. Якщо покупець згоден без знижки — створіть нове замовлення.",
    },
    conflictUnknown:
      "Замовлення змінилося, і зміну не збережено. Оновіть сторінку й спробуйте ще раз.",
    reloadCta: "Оновити",

    // TASK-622: 403 на зміні замовлення чи оплати. Раніше мапер конфліктів
    // бачив у тілі поле `error` («Forbidden») і казав «замовлення змінилося,
    // оновіть сторінку» — оператор оновлював вічно, бо перезавантаження права
    // не дає. Називаємо справжню причину і того, хто може її усунути.
    forbidden:
      "У вас немає права на цю дію — зміну не збережено. Якщо вона потрібна, попросіть власника магазину надати доступ.",
    // TASK-621: рядок історії про подію оплати, яку магазин відхилив. Раніше
    // таймлайн показував «Оплачено → Оплачено» — ніби нічого не сталося.
    // `requested` — чого просила подія; `current` — що лишилось насправді.
    paymentEventRefusedLabel: (requested: string, current: string) =>
      `Відхилено подію оплати: «${requested}» (статус оплати лишився «${current}»)`,
    // Рядки, записані до TASK-621, не зберегли, чого просила подія.
    paymentEventRefusedLegacyLabel: (current: string) =>
      `Відхилено подію оплати (статус оплати лишився «${current}»)`,
    paymentEventRefusedHistoryNote:
      "Платіжна система повідомила про зміну, яку магазин не прийняв: такий перехід статусу оплати заборонений. Гроші й статус не змінились; подробиці — в журналі сервера.",

    // --- «Змінити статус ▾» як меню (хвиля 198, TASK-1046, К2) ----------------
    // Перелік дозволених — від сервера; причина «недоступно» лише пояснює,
    // правило лишається на сервері.
    menuCurrent: (status: string) => `Зараз: ${status}`,
    menuAllowed: "Можна змінити на",
    menuUnavailable: "Недоступно зараз",
    menuAskPayment: "спитаємо про оплату",
    reasonNoWayBack: "назад не можна",
    // «Повернення коштів» у меню більше немає (R2, TASK-1969): статус ставиться
    // сам, коли виплати за заявками покривають повернений товар.
    reasonRefundedFinal: "кошти вже повернено",
    reasonReviveFirst: "спершу відновіть замовлення",
    reasonOther: "не з поточного статусу",
    // Головна кнопка — природний наступний крок.
    nextConfirm: "Підтвердити",
    nextShip: "Відправити",
    nextDeliver: "Позначити отриманим",
    // Скасоване замовлення ніколи не стає «Повернення коштів» (R2, TASK-1970):
    // гроші, що повернулися після скасування, видно на самому бейджі статусу.
    cancelledRefunded: "Скасовано · кошти повернено",
    cancelledPartlyRefunded: "Скасовано · повернуто частково",

    // --- Конфлікт двох операторів на картці (R3, TASK-1972, AD-ORD-67/105) ----
    // Після 409 ORDER_STALE оператор бачить версію колеги поруч зі своєю
    // чернеткою і вирішує сам — повторне «Зберегти» без цього кроку не йде.
    staleReviewTitle:
      "Поки ви редагували, хтось інший змінив це замовлення. Ваші зміни ще не збережені.",
    staleReviewDiverging:
      "Колега змінив ті самі поля. Порівняйте і виберіть, що залишити:",
    staleReviewRefreshed:
      "Колега змінив інші поля — вони вже оновлені на екрані. Ваша чернетка на місці.",
    staleReviewTheirs: "Версія колеги",
    staleReviewMine: "Ваша чернетка",
    staleReviewEmpty: "(порожньо)",
    staleReviewTakeTheirs: "Взяти версію колеги",
    staleReviewKeepMine: "Переглянув(-ла) — зберегти мою чернетку",
    staleReviewAcknowledge: "Зрозуміло",
    staleReviewSaveHint: "Щоб зберегти, спершу перегляньте зміни колеги вище.",
    // Свіжу версію після 409 не вдалося завантажити (мережа). Кнопки «Оновити»
    // більше немає — повторне «Зберегти» знову отримає 409 і спробує ще раз.
    staleReviewFetchFailed:
      "Хтось інший щойно змінив це замовлення, але його версію не вдалося завантажити. Ваша зміна не збережена — натисніть «Зберегти» ще раз, щоб побачити версію колеги.",
    // Головна кнопка на самовивозі (TASK-2052): той самий перехід у SHIPPED, але
    // замовлення нікуди не їде — воно чекає в пункті видачі.
    nextPickupReady: "Готово до видачі",
    // «Створити копію» (TASK-2048): позначки в історії обох замовлень і вихід
    // поруч із помилкою промокоду (AD-ORD-96).
    copiedToOrderHistoryNote: "Створено копію цього замовлення",
    copyOfOrderHistoryNote: "Створено як копію іншого замовлення",
    promoCopyHint:
      "Відновити не можна, але можна створити копію без промокоду — за поточними цінами.",
    // TASK-2575: рядок CANCELLED → CANCELLED, коли відмовну посилку прийняли
    // на склад, — у стрічці лише ця позначка, без «Скасовано → Скасовано».
    parcelReturnedHistoryNote: "Посилку повернуто на склад — залишок повернуто",
    // TASK-2083: рядок «той самий статус → той самий», коли покупець після
    // невдалої онлайн-оплати перейшов на оплату при отриманні.
    payOnDeliveryChosenHistoryNote: "Покупець обрав оплату при отриманні",
    // TASK-2050: «Відмова / не забрав» — скасоване відправлене замовлення.
    // Значок у шапці картки та в рядку списку; повернення коштів має
    // пріоритет («Скасовано · кошти повернено»).
    cancelledRefusal: "Скасовано · відмова",
    // Позначка під рядком історії «Відправлено → Скасовано» — це не звичайне
    // скасування.
    parcelRefusedHistoryNote: "Відмова / не забрав — посилка їде назад",
    // TASK-2049: «Заміна із заліком» — на оригіналі та на замовленні-заміні.
    replacementOrderCreatedHistoryNote:
      "Створено замовлення на заміну за поверненням",
    replacementForReturnHistoryNote: "Створено як заміну за поверненням",
  },

  // --- Оплата з одного місця (R2: TASK-1967 / 1807 / 2047) --------------------
  // Гроші замовлення — це журнал записів (надходження, виплати, сторно), а статус
  // оплати й «Борг» / «Винні покупцю» — похідні від нього на сервері. Блок лише
  // показує ці числа й записує нові факти; жодна сума тут не перераховується.
  orderMoney: {
    heading: "Оплата",
    loading: "Завантажуємо оплату…",
    loadError: "Не вдалося завантажити оплату замовлення. Оновіть сторінку.",
    summaryAria: "Підсумок оплати",
    paidOf: (paid: string, total: string) => `Сплачено ${paid} з ${total}`,
    refunded: (amount: string) => `Повернуто ${amount}`,
    // «Борг» — лише на доставленому замовленні (як мітка в шапці й фільтр
    // `hasDebt`, TASK-1968); до того та сама сума — просто «До сплати».
    debt: (amount: string) => `Борг ${amount}`,
    toPay: (amount: string) => `До сплати ${amount}`,
    owedToCustomer: (amount: string) => `Винні покупцю ${amount}`,

    // TASK-1807: на що чекаємо — за способом оплати й доставки, а не один текст
    // «Гроші від НП» на будь-якому замовленні.
    dueNovaPoshta: (amount: string) => `Післяплата · ${amount}`,
    dueNovaPoshtaHint:
      "Гроші надійдуть від Нової Пошти після того, як покупець забере посилку. Коли переказ прийде — запишіть надходження.",
    duePickup: (amount: string) => `Оплата на точці самовивозу · ${amount}`,
    duePickupHint:
      "Покупець платить, коли забирає замовлення. Прийняли гроші — запишіть надходження.",
    dueCourier: (amount: string) => `Оплата кур'єру · ${amount}`,
    dueCourierHint:
      "Покупець платить кур'єру під час доставки. Кур'єр передав гроші — запишіть надходження.",
    dueOther: (amount: string) => `Очікуємо оплату · ${amount}`,
    dueOtherHint:
      "Доставку домовлено окремо. Коли гроші надійдуть — запишіть надходження.",
    dueBankTransfer: (amount: string) => `Переказ на рахунок ФОП · ${amount}`,
    dueBankTransferHint:
      "Покупець оплачує переказом на рахунок ФОП. Коли гроші прийдуть на рахунок — запишіть надходження.",

    // Чипи над журналом.
    unmatchedRefundChip:
      "LiqPay повідомив про повернення, якого немає в журналі — запишіть його",
    legacyUnknownChip: "Вкажіть суму повернення",
    legacyUnknownHint:
      "Попередня версія позначила повернення без суми. Запишіть виплату з фактичною сумою.",

    // --- Журнал --------------------------------------------------------------
    journalHeading: "Журнал оплат",
    journalEmpty: "Грошей за цим замовленням ще не надходило й не поверталося.",
    directionIn: "Надходження",
    directionOut: "Виплата",
    reversalLabel: "Сторно",
    actorLiqPay: "LiqPay",
    actorSystem: "Система",
    reversedBy: "Сторновано",
    reversedByLink: "до запису сторно",
    reversalOf: (date: string) => `Сторно запису від ${date}`,
    forReturn: "За заявкою на повернення",
    requestedChip: "Очікує підтвердження LiqPay",
    voidedChip: "Анульовано",
    voidReason: (reason: string) => `Причина анулювання: ${reason}`,
    legacyChip: "Перенесено з попередньої версії",
    // Вид запису в журналі — іменник.
    kindLabels: {
      LIQPAY_PAYMENT: "Оплата через LiqPay",
      COD_NOVA_POSHTA: "Післяплата Нової Пошти",
      PAID_AT_POINT: "Оплата на точці",
      PAID_TO_COURIER: "Оплата кур'єру",
      BANK_TRANSFER: "Переказ на рахунок ФОП",
      LIQPAY_REFUND: "Повернення через LiqPay",
      CASH_REFUND: "Повернення готівкою на точці",
      TRANSFER_REFUND: "Повернення переказом",
      // TASK-2048: «Залік» — пара записів «Створити копію».
      OFFSET_TO_ORDER: "Залік на копію",
      OFFSET_FROM_ORDER: "Залік з оригіналу",
    },

    // --- «Записати надходження» (orders:write) ------------------------------
    receiptAction: "Записати надходження",
    receiptTitle: "Записати надходження",
    receiptDescriptionDue: (due: string) =>
      `Покупець ще винен ${due}. Можна записати й частину — передоплату чи часткову оплату.`,
    receiptDescriptionNothingDue:
      "Покупець нічого не винен — будь-яка сума буде переплатою, тож вкажіть причину.",
    receiptKindLegend: "Як надійшли гроші",
    // TASK-1807: назва варіанта — за способом доставки замовлення.
    receiptKinds: {
      COD_NOVA_POSHTA: "Гроші від НП отримано",
      PAID_AT_POINT: "Оплачено на точці",
      PAID_TO_COURIER: "Оплачено кур'єру",
      BANK_TRANSFER: "Переказ на рахунок ФОП",
    },
    noteLabel: "Примітка",
    overpaymentReasonLabel: "Причина переплати",
    overpaymentHint: (due: string) =>
      `Сума більша, ніж покупець ще винен (${due}) — напишіть причину переплати.`,
    receiptSubmit: (amount: string) => `Записати ${amount}`,
    receiptSubmitBare: "Записати",
    receiptToast: "Надходження записано",

    // --- Сума й причина (спільне для діалогів) ------------------------------
    amountLabel: "Сума, ₴",
    amountHint: "Наприклад, 1299 або 1 299,50.",
    amountInvalid: "Вкажіть суму числом, до двох знаків після коми.",
    amountZero: "Сума має бути більшою за нуль.",
    amountTooLarge: (max: string) => `Не більше ніж ${max}.`,
    reasonLabel: "Причина",
    reasonRequired: "Напишіть причину.",
    cancel: "Скасувати",

    // --- «Повернути гроші» без заявки (payments:refund) ----------------------
    payoutAction: "Повернути гроші",
    payoutTitle: "Повернути гроші покупцеві",
    payoutDescription: (max: string) =>
      `Без заявки можна повернути до ${max}: замовлення скасоване або покупець переплатив.`,
    payoutMethodLegend: "Як повертаємо",
    payoutMethods: {
      CASH_REFUND: "Готівкою на точці",
      TRANSFER_REFUND: "Переказом",
      LIQPAY_REFUND: "Через LiqPay",
    },
    payoutLiqpayHint:
      "Гроші повернуться на картку покупця. Запис чекатиме підтвердження LiqPay.",
    payoutAttemptLabel: "Оплата LiqPay, з якої повертаємо",
    payoutAttemptOption: (id: string, amount: string) =>
      `${id} · можна повернути ${amount}`,
    payoutCommentLabel: "Коментар",
    // Без заявки ніщо інше в журналі не каже, чому гроші пішли.
    payoutReasonHint: "Наприклад: замовлення скасовано, покупець переплатив.",
    payoutSubmit: (amount: string) => `Повернути ${amount}`,
    payoutSubmitBare: "Повернути",
    payoutToast: "Виплату записано",
    payoutLiqpayToast:
      "Запит на повернення надіслано в LiqPay — запис чекає підтвердження.",
    // Відправлене замовлення без переплати: гроші — лише через заявку.
    payoutViaReturn:
      "Гроші за відправлений товар повертаються через заявку на повернення.",
    // Not «Оформити повернення» verbatim: the header carries a button with that
    // name already, and two identical names on one card are one too many.
    payoutViaReturnAction: "Оформити повернення на позиції",
    payoutViaReturnNoAccess:
      "Заявку оформлює працівник із правом на повернення.",
    // --- «Виплатити» за заявкою (R2, TASK-2046) — той самий діалог ----------
    payoutForReturnAction: "Виплатити",
    payoutForReturnTitle: "Виплатити за заявкою",
    payoutForReturnDescription: (due: string) =>
      `За заявкою до виплати ${due}. Можна виплатити частинами — решта лишиться до виплати.`,
    payoutForReturnSubmit: (amount: string) => `Виплатити ${amount}`,

    // --- Сторно й анулювання (payments:correct) -----------------------------
    reverseAction: "Сторнувати",
    reverseActionAria: (what: string) => `Сторнувати «${what}»`,
    reverseTitle: "Сторнувати запис",
    reverseDescription: (what: string) =>
      `Запис «${what}» лишиться в журналі закресленим, а поруч з'явиться сторно на ту саму суму. Статус оплати перерахується.`,
    reverseSubmit: "Сторнувати",
    reverseToast: "Запис сторновано",
    voidAction: "Анулювати запит",
    voidActionAria: (what: string) => `Анулювати запит «${what}»`,
    voidTitle: "Анулювати запит на повернення",
    voidDescription:
      "Лише якщо LiqPay не провів повернення (наприклад, відмовив). Сума знову стане доступною для повернення.",
    voidSubmit: "Анулювати",
    voidToast: "Запит анульовано",

    // --- Спроби LiqPay (лише показ) -----------------------------------------
    attemptsShow: "Показати спроби оплати LiqPay",
    attemptsHide: "Сховати спроби оплати LiqPay",

    // --- Відмови сервера: що сталося і що робити -----------------------------
    // «Спробуйте ще раз» — лише там, де повтор справді може пройти.
    errors: {
      ORDER_STALE:
        "Поки ви заповнювали форму, оплата цього замовлення змінилася (можливо, прийшло повідомлення від LiqPay). Дані оновлено — перевірте суми й запишіть заново.",
      ORDER_MONEY_IN_KIND_NOT_ALLOWED:
        "Такий вид надходження не підходить до способу доставки цього замовлення. Оберіть варіант зі списку.",
      ORDER_MONEY_OVERPAYMENT_REASON_REQUIRED:
        "Сума більша, ніж покупець ще винен. Напишіть причину переплати або зменшіть суму.",
      ORDER_MONEY_PAYOUT_REASON_REQUIRED:
        "Повернення без заявки потребує причини. Напишіть, чому гроші повертаються.",
      ORDER_MONEY_NOTHING_PAID:
        "За цим замовленням немає сплачених грошей, які можна повернути.",
      ORDER_MONEY_ORDER_LIVE:
        "Замовлення ще в роботі. Спершу скасуйте його — тоді гроші можна буде повернути тут.",
      ORDER_MONEY_RETURN_REQUIRED:
        "Гроші за відправлений товар повертаються через заявку. Оформіть повернення на позиції, які повертають.",
      ORDER_MONEY_RETURN_NOT_REFUND:
        "Виплата можлива лише за заявкою з рішенням «Повернути гроші».",
      ORDER_MONEY_RETURN_NOT_RECEIVED:
        "Товар за заявкою ще не отримано. Спершу позначте його отриманим.",
      ORDER_MONEY_VOID_REFUSED:
        "Анулювати можна лише запит на повернення через LiqPay, який ще чекає підтвердження. Цей уже підтверджено або анульовано.",
      ORDER_MONEY_REVERSAL_REFUSED:
        "Цей запис сторнувати не можна: його вже сторновано, це саме сторно або запис від LiqPay.",
      ORDER_MONEY_ENTRY_INVALID:
        "Сервер не прийняв запис: перевірте суму (більша за нуль) і причину.",
      PAYMENT_REFUND_OUTCOME_UNKNOWN:
        "LiqPay не відповів, тож невідомо, чи пішли гроші. Запит лишається «Запитано» й рахується в повернутому — система сама перевірить його статус. Не повторюйте повернення: якщо за кілька годин запит не підтвердиться, перевірте платіж у кабінеті LiqPay і лише тоді анулюйте його.",
      exceedsPaid: (available: string) =>
        `Не можна повернути більше, ніж сплачено й ще не повернуто: доступно ${available}.`,
      receiptReversalBelowRefunded:
        "Після сторно цього надходження повернутим лишилося б більше, ніж сплачено. Спершу сторнуйте виплату.",
      notFound: "Замовлення або запис не знайдено — оновіть сторінку.",
      generic:
        "Не вдалося зберегти: сервер не відповів. Перевірте з'єднання й спробуйте ще раз.",
    },
    // TASK-2048: друге замовлення пари «Залік» — посилання під записом.
    offsetToOrder: (number: string) => `Зараховано в ${number}`,
    offsetFromOrder: (number: string) => `Перенесено з ${number}`,
    // TASK-2049: залік суми повернення в замовлення на заміну — запис на
    // оригіналі (має і заявку, і друге замовлення) та рядок підсумку.
    offsetReplacementOut: "Залік на заміну",
    replacementCredit: (amount: string) => `Залік на заміну: ${amount}`,
  },

  // --- Гроші за заявкою на повернення (R2, TASK-2046) -------------------------
  // «До повернення» — вартість повернених позицій мінус частка промокоду; її
  // можна лише зменшити з причиною. Виплати — записи журналу грошей замовлення
  // з цією заявкою; «Гроші повернуто» ставиться сам, коли вони покривають суму.
  returnMoney: {
    heading: "Гроші за заявкою",
    loading: "Завантажуємо виплати…",
    loadError: "Не вдалося завантажити виплати за заявкою. Оновіть сторінку.",
    creditLabel: "До повернення",
    creditReason: (reason: string) => `Зменшено: ${reason}`,
    paidOutLabel: "Виплачено",
    owedToCustomer: (amount: string) => `Винні покупцю ${amount}`,
    unpaidOrder: "Оплати не було — гроші не повертаються, лише товар.",
    nothingHeld:
      "Усі сплачені за замовленням гроші вже повернуто — виплачувати нічого.",
    awaitingGoods: "Виплатити можна, коли товар отримано.",
    payoutsHeading: "Виплати",
    payoutsEmpty: "Виплат за заявкою ще не було.",
    reversedChip: "Сторновано",
    // Без `orders:read` журнал замовлення недоступний — суми з самої заявки.
    payoutsNoAccess: "Журнал виплат бачить працівник із правом на замовлення.",

    // «Зменшити» (returns:write).
    reduceAction: "Зменшити",
    reduceActionAria: "Зменшити суму до повернення",
    reduceTitle: "Зменшити суму до повернення",
    reduceDescription: (current: string, paidOut: string) =>
      `Зараз до повернення ${current}. Суму можна лише зменшити, і не нижче за вже виплачене (${paidOut}).`,
    reduceAmountLabel: "Нова сума, ₴",
    reduceAboveCurrent: (current: string) =>
      `Не більше за поточну суму ${current} — її можна лише зменшити.`,
    reduceBelowPaidOut: (paidOut: string) =>
      `Не менше за вже виплачене ${paidOut}. Щоб зменшити ще — спершу сторнуйте виплату.`,
    reduceReasonLabel: "Причина",
    reduceReasonHint: "Збережеться в заявці й у журналі дій.",
    reduceSubmit: (amount: string) => `Зменшити до ${amount}`,
    reduceSubmitBare: "Зменшити",
    reduceToast: "Суму до повернення зменшено.",
    reduceFailed:
      "Не вдалося зберегти: сервер не відповів. Перевірте з'єднання й спробуйте ще раз.",
    // TASK-2049: за рішенням «Заміна» сума не виплачується, а зараховується.
    replacementCreditLabel: "Залік на заміну",
    replacementCreditHint:
      "За рішенням «Заміна» гроші не виплачують: ця сума піде в оплату замовлення на заміну.",
    replacementOffsetTo: (number: string) =>
      `Зараховано в замовлення ${number}`,
  },

  // --- Посилання для покупця (TASK-484) ---------------------------------------
  // Телефонне замовлення отримує той самий токен, що й гостьовий чекаут. Сирий
  // токен існує рівно мить створення — у базі лежить тільки SHA-256, — тому вся
  // ця гілка текстів написана навколо одного факту: показати посилання ще раз
  // неможливо, можна лише видати нове, і старе після цього перестає працювати.
  orderAccess: {
    heading: "Посилання для покупця",
    description:
      "Покупець відкриє своє замовлення за цим посиланням — без реєстрації та входу. " +
      "Надішліть його у Viber, Telegram або SMS.",
    // Написано так, щоб оператор розумів ціну кнопки ДО натискання.
    rotateHint:
      "Показати попереднє посилання неможливо: ми зберігаємо лише його відбиток. " +
      "Можна видати нове — тоді старе перестане відкривати замовлення.",
    issue: "Видати нове посилання",
    issuing: "Створюємо посилання…",
    issuedHeading: "Нове посилання створено",
    // Показуємо рівно один раз — і кажемо про це, поки воно ще на екрані.
    issuedOnceWarning:
      "Скопіюйте посилання зараз — після оновлення сторінки воно більше не відобразиться.",
    issuedAt: (date: string) => `Видано ${date}`,
    copy: "Скопіювати",
    copied: "Скопійовано",
    copyFailed: "Не вдалося скопіювати",
    copyAria: "Скопіювати посилання на замовлення",
    linkAria: "Посилання на замовлення для покупця",
    failed: "Не вдалося створити посилання. Спробуйте ще раз.",
    // 400 з ендпоінта: STORE_CLIENT_URL не налаштовано. Це дефект розгортання, а
    // не помилка оператора, тому текст каже, кого кликати.
    failedNotConfigured:
      "Адресу вітрини не налаштовано, тому посилання створити неможливо. Зверніться до розробника.",
    // TASK-623: API видає посилання лише гостьовому замовленню (userId === null).
    // Акаунтне — і гостьове, яке потім привласнив зареєстрований покупець, — 409.
    accountOrderHint:
      "Посилання видаються лише для гостьових замовлень: це замовлення належить акаунту, і покупець бачить замовлення в кабінеті.",
    // 409 після натискання: замовлення привласнили акаунту вже після того, як
    // сторінку було відкрито.
    failedAccountOrder:
      "Замовлення вже належить акаунту — посилання не видається, покупець бачить замовлення в кабінеті.",
  },

  // --- Returns / RMA (TASK-340) -----------------------------------------------
  returns: {
    metaTitle: "Повернення — Адмін",
    metaTitleDetail: (id: string) => `Повернення ${id} — Адмін`,
    heading: "Повернення",
    back: "← Повернення",

    filterStatusAria: "Фільтр за статусом повернення",
    allStatuses: "Усі статуси",
    loadError: "Не вдалося завантажити повернення. Спробуйте ще раз.",
    loadOneError: "Не вдалося завантажити повернення. Спробуйте ще раз.",
    empty: "Запитів на повернення ще немає.",
    emptyStatus: (s: string) => `Немає повернень зі статусом «${s}».`,

    colReturn: "№",
    colOrder: "Замовлення",
    colStatus: "Статус",
    // Одиниці, а не рядки (TASK-1056): «2» — це два чохли, не дві позиції.
    colItems: "Шт.",
    colRequested: "Подано",
    // R2 (TASK-2046): гроші заявки — з журналу. Колонка сортується за «до
    // повернення» (`creditKop`), тож так і названа; під сумою — що ще винні
    // (товар отримано) або що вже виплачено.
    colCredit: "До повернення",
    creditOwed: (amount: string) => `винні ${amount}`,
    creditPaidOut: (amount: string) => `виплачено ${amount}`,
    rowAria: (id: string) => `Повернення ${id}`,
    viewOrder: "Замовлення",

    // Ukrainian labels for ReturnStatus. RECEIVED and REFUNDED are worded so the
    // difference is unmistakable: the goods arriving and the money going out are
    // two separate events, and conflating them is how a shop refunds twice.
    statusREQUESTED: "Запит",
    statusAPPROVED: "Схвалено",
    statusREJECTED: "Відхилено",
    statusRECEIVED: "Товар отримано",
    statusREFUNDED: "Гроші повернуто",

    reason: "Причина від клієнта",
    noReason: "Причину не вказано",
    operatorNotes: "Внутрішні примітки",
    operatorNotesPlaceholder: "Нотатка для команди…",
    operatorNotesHint: "Бачить лише команда.",
    restockedAt: "Повернуто на склад",
    notRestocked: "На склад не повертали",
    itemsHeading: "Що повертають",
    itemProduct: "Товар",
    itemQty: "Шт.",
    itemPrice: "Ціна",

    // --- Resolve action -------------------------------------------------------
    // Wave 198 (TASK-1056): one «Наступний крок» card with only the actions the
    // status allows, instead of a status select + one «Зберегти рішення».
    resolveHeading: "Наступний крок",
    resolveNoTransitions:
      "Це повернення завершене — змінити його статус більше не можна.",
    // TASK-794 — the limit is `ResolveReturnDto.operatorNotes` (@MaxLength).
    operatorNotesTooLong: "Примітка має містити не більше 2000 символів.",
    // `restock` is explicit rather than inferred from the status because "the
    // parcel arrived" and "the contents are sellable again" are different claims.
    // Ticked by default since wave 198 (Р3): most parcels come back sellable.
    resolveRestockHint:
      "Зніміть, якщо товар пошкоджений і продавати його не можна.",
    resolveRestockAlreadyDone:
      "Товар уже повернуто на склад — повторно це зробити не можна.",
    resolveSuccess: "Рішення збережено.",
    resolveFailed: "Не вдалося зберегти рішення. Спробуйте ще раз.",
    // 409 from the return state machine / the double-restock guard.
    resolveConflict:
      "Повернення вже змінилося — оновіть сторінку й прийміть рішення ще раз.",
    // TASK-956: this used to say «Повернення товару на склад доступне лише для
    // статусу…» for EVERY 400 — false for most of them. Field-specific refusals
    // now go under their field; this is what is left.
    resolveBadRequest:
      "Сервер не прийняв цей крок. Перевірте суму й примітку та спробуйте ще раз.",

    // Free-text search (TASK-423). The queue had none, so an operator with the
    // customer on the phone could only page through it. The placeholder names
    // what the term is actually matched against — the return id, the order
    // number, the customer's email or phone, and the reason they wrote. Not the
    // name: the API does not search it (TASK-1056's API tail).
    searchPlaceholder:
      "Номер повернення чи замовлення, телефон, email або причина…",
    searchAria: "Пошук повернень",

    // --- Доступ до розділу (TASK-370) -----------------------------------------
    // Сторінки прикривав лише AdminShellGuard по isStaff, тож будь-який
    // співробітник відкривав чужі повернення, набравши адресу руками.
    forbidden: "У вас немає доступу до розділу повернень.",
    forbiddenHint:
      "Попросіть власника видати вам право «Переглядати повернення» — він робить це в розділі «Співробітники» → ваша картка → вкладка «Права».",

    // --- Заявка від оператора (TASK-469) --------------------------------------
    // Гість і телефонний покупець акаунта не мають, тож покупецька форма для них
    // фізично не відкривається — заявку заводить оператор.
    createSuccess: "Заявку на повернення створено.",
    createFailed: "Не вдалося створити заявку. Спробуйте ще раз.",
    createdByOperator: "Заявку створив оператор",

    // --- Реєстр і картка (хвиля 198, TASK-1056, ReturnsProposal Р1–Р6) --------
    itemForms: ["заявка", "заявки", "заявок"],
    summaryFound: "Знайдено",
    viewDefault: "Стандартний",
    // Швидкі види за етапом — над тим самим `?status=`, тож глибокі посилання
    // працюють як раніше. Лічильників немає: API їх не віддає (хвіст TASK-1056).
    tabNew: "Нові",
    tabAwaitingGoods: "Чекаємо товар",
    tabRefundDue: "Повернути гроші",
    tabDone: "Завершені",
    tabRejected: "Відхилені",
    tabAll: "Усі",
    filterStatus: "Етап",
    filtersApply: "Показати заявки",
    colReason: "Причина",
    colAmount: "Сума",
    // «Вік» незакритої заявки — під датою подання.
    ageWaiting: (days: number) =>
      days < 1 ? "чекає менше доби" : `чекає ${days} дн`,
    ageAwaitingGoods: (days: number) =>
      days < 1 ? "чекаємо товар менше доби" : `чекаємо товар ${days} дн`,
    ageRefundDue: "повернути гроші",
    units: (count: number) => `${count} шт.`,
    sortRequestedDesc: "подано, нові зверху",
    sortRequestedAsc: "подано, старі зверху",
    sortStatusAsc: "статус, від нових до завершених",
    sortStatusDesc: "статус, від завершених до нових",
    sortRefundedDesc: "до повернення, більші зверху",
    sortRefundedAsc: "до повернення, менші зверху",
    rowOpen: "Відкрити",
    rowOpenNewTab: "Відкрити в новій вкладці",
    rowCopyNumber: "Скопіювати номер",
    rowOpenOrder: "Відкрити замовлення",
    copiedNumber: (number: string) => `Номер ${number} скопійовано.`,
    copyFailed:
      "Не вдалося скопіювати — браузер не дав доступу до буфера обміну.",
    cardActionsAria: "Дії із заявкою",
    submittedAt: (date: string) => `подано ${date}`,
    // Кроки заявки (Р3–Р5).
    stepsAria: "Етапи заявки",
    stepNow: "зараз",
    itemLineForms: ["позиція", "позиції", "позицій"],
    itemsCount: (linesLabel: string, units: number) =>
      `${linesLabel} · ${units} шт.`,
    itemSum: "Сума",
    itemsTotal: "Сума позицій",
    // «Наступний крок» — лише дії, доречні для статусу (Р3–Р5).
    nextRequested: "Перевірте причину й вирішіть, чи приймаєте повернення.",
    nextApproved: "Коли посилка від клієнта прийде й ви її перевірите:",
    restockUnits: (count: number) => `Повернути товар на склад (${count} шт.)`,
    markReceived: "Товар отримано",
    // R2 (TASK-2046): гроші виплачують у картці «Гроші за заявкою» нижче —
    // статус «Гроші повернуто» ставиться сам, коли виплати покриють суму.
    nextReceived: (restocked: boolean) =>
      restocked
        ? "Товар отримано й повернуто на склад. Лишилось виплатити гроші — нижче, у «Гроші за заявкою»."
        : "Товар отримано. Лишилось виплатити гроші — нижче, у «Гроші за заявкою».",
    saving: "Зберігаємо…",
    notesEdit: "Змінити",
    notesEditHint: "Збережеться разом із наступним кроком.",
    notesEmpty: "Приміток немає.",

    // --- Рішення за заявкою (TASK-1961, TASK-2044; B-12 §1.1) -----------------
    // Одна заявка — різні рішення. Ті самі слова для «чого хоче покупець», щоб
    // оператор одразу бачив розбіжність «хоче ремонт» / «рішення: гроші».
    decisionREFUND: "Гроші",
    decisionREPLACEMENT: "Заміна",
    decisionREPAIR: "Ремонт",
    decisionREJECT: "Відмова",
    requestedOutcome: "Чого хоче покупець",
    outcomeNotGiven: "не вказано",
    // Заявку, яку оператор заводить за покупця, підписує оператор.
    reasonOperator: "Коментар оператора",
    // Три позначки часу (AD-RET-05): у житті вони розходяться на дні.
    datesAria: "Дати заявки",
    dateRequested: "Подано",
    dateDecided: "Вирішено",
    dateNotDecided: "Ще не вирішено",
    decisionHeading: "Рішення",
    decisionNone: "Рішення ще не ухвалено.",
    decisionReason: "Причина",
    decisionReasonHint: "бачить покупець",
    decisionNoReason: "Без причини",
    decisionAuthor: "Автор",
    decisionAuthorUnknown: "невідомо",
    decisionDate: "Дата",
    // Рішення, перенесені з даних до B-12: ні причини, ні автора тоді не писали.
    decisionLegacyMarker: "до B-12",
    decisionLegacyHint:
      "Ухвалено до B-12 — причину й автора тоді не записували.",
    decisionHistoryToggle: (count: number) => `Історія рішень (${count})`,
    // Форма рішення (features/return-decide).
    decideHeading: (hasDecision: boolean) =>
      hasDecision ? "Змінити рішення" : "Ухвалити рішення",
    decideOpen: "Змінити рішення…",
    decideReason: "Причина для покупця",
    decideReasonPlaceholder:
      "Наприклад: на корпусі сліди удару — це не гарантійний випадок",
    decideReasonHint:
      "Бачить покупець. Обов'язкова при відмові та при зміні рішення.",
    decideSubmit: "Зберегти рішення",
    decideSuccess: "Рішення збережено.",
    decideDecisionRequired: "Оберіть рішення.",
    decideReasonRequired: "Вкажіть причину — її побачить покупець.",
    decideReasonTooLong: "Причина має містити не більше 1000 символів.",
    decideUnchanged: "Рішення й причина ті самі — змініть хоча б одне.",
    decideLocked:
      "Гроші за цією заявкою вже повернуто — рішення більше не змінюється.",
    decideRefundRecorded:
      "У заявці вже записано суму повернення — заміну чи ремонт обрати не можна.",
    decideConflict:
      "Заявка вже змінилася — сторінку оновлено, перевірте рішення ще раз.",
    // TASK-1966: the remainder comes from the server's RETURN_QUANTITY_EXCEEDED.
    decideQuantityExceeded: (remaining: number | null) =>
      remaining === null
        ? "Прийняти заявку знову не можна: частину цих позицій уже заявлено в іншій заявці."
        : `Прийняти заявку знову не можна: позицію вже заявлено в іншій заявці — для повернення лишилось ${remaining} шт.`,
    decideFailed: "Не вдалося зберегти рішення. Спробуйте ще раз.",
    // «Наступний крок» після рішення: статуси «Схвалено» / «Відхилено» ставить
    // рішення, а не кнопка.
    nextRejected: "Заявку відхилено. Щоб прийняти її, змініть рішення.",
    nextReceivedNoRefund: (decision: string | null) =>
      decision
        ? `Товар отримано. Рішення — «${decision}», тож гроші за цією заявкою не повертають.`
        : "Товар отримано. Гроші повертають лише за рішенням «Гроші».",

    // --- «Оформити повернення» з картки замовлення (TASK-1963) ----------------
    // Явна дія замість побічного ефекту статусу «Повернення коштів»: оператор
    // обирає позиції й кількості, статус замовлення не змінюється.
    createAction: "Оформити повернення",
    createTitle: (number: string) => `Оформити повернення · ${number}`,
    createDescription:
      "Оберіть позиції й кількість, яку покупець повертає. Статус замовлення не зміниться.",
    createItemsLegend: "Позиції",
    createRemaining: (remaining: number, ordered: number) =>
      `можна повернути ${remaining} з ${ordered}`,
    createAlreadyClaimed: "Уже заявлено",
    createQuantityAria: (name: string) => `Кількість до повернення: ${name}`,
    createDecrease: (name: string) => `Менше: ${name}`,
    createIncrease: (name: string) => `Більше: ${name}`,
    createOutcomeNone: "Не сказав",
    createCommentHint: "Покупець побачить цей текст у своїй заявці.",
    createCommentPlaceholder:
      "Наприклад: покупець подзвонив — не підійшов розмір",
    createSubmit: "Створити заявку",
    createNothingSelected: "Оберіть хоча б одну позицію",
    createClaimsLoadError:
      "Не вдалося завантажити наявні заявки — залишок перевірить сервер.",
    createDone: "Заявку створено. Статус замовлення не змінено.",
    createOpenReturn: (number: string) => `Відкрити заявку ${number}`,
    createClose: "Закрити",
    createdByOperatorName: (name: string) => `Заявку створив оператор ${name}`,

    // --- Ремонт у п'ять кроків (TASK-2045; B-12 §1.7) --------------------------
    // Перший крок — саме рішення «Ремонт»; далі чотири кроки, які записує
    // оператор, строго по черзі. Сервіс, ТТН і результат бачить покупець,
    // примітку — лише персонал.
    repairHeading: "Ремонт",
    repairStepsAria: "Кроки ремонту",
    repairStepDecision: "Рішення «Ремонт»",
    repairStepACCEPTED: "Прийнято від покупця",
    repairStepSENT_TO_SERVICE: "Передано в сервіс",
    repairStepRETURNED_FROM_SERVICE: "Повернуто з сервісу",
    repairStepHANDED_TO_CUSTOMER: "Видано покупцю",
    repairResultREPAIRED: "Відремонтовано",
    repairResultUNREPAIRABLE: "Не підлягає ремонту",
    repairStepDone: "виконано",
    repairStepNext: "наступний крок",
    repairStepPending: "ще не виконано",
    repairRecordedBy: (date: string, name: string | null) =>
      name ? `${date} · ${name}` : `${date} · автор невідомий`,
    repairService: "Сервіс",
    repairTtn: "ТТН",
    repairPoint: "Точка видачі",
    repairNote: "Примітка",
    repairPurchaseDate: (date: string) => `Дата покупки: ${date}`,
    repairWarrantyNotChecked: "Гарантійний строк система не перевіряє.",
    repairUnrepairableHint:
      "Товар не підлягає ремонту — змініть рішення на «Заміна» або «Гроші» з причиною.",
    repairToDecision: "До картки «Рішення»",
    repairComplete: "Ремонт завершено — товар видано покупцю.",
    repairFormHeading: (step: string) => `Наступний крок: ${step}`,
    repairServiceLabel: "Куди передали",
    repairServicePlaceholder: "Наприклад: сервісний центр «iCenter», Київ",
    repairTtnLabel: "ТТН",
    repairTtnPlaceholder: "20450000000000",
    repairHandoverTtnLabel: "ТТН відправлення покупцю",
    repairHandoverPointLabel: "або точка видачі",
    repairHandoverPointPlaceholder: "Наприклад: магазин на Хрещатику, 22",
    repairCustomerSeesHint: "Бачить покупець.",
    repairResultLegend: "Результат ремонту",
    repairNoteLabel: "Примітка",
    repairNoteHint: "Бачить лише персонал.",
    repairSubmit: (step: string) => `Записати: ${step}`,
    repairSuccess: (step: string) => `Крок «${step}» записано.`,
    repairResultRequired: "Оберіть результат ремонту.",
    repairServiceTooLong: "Не більше 300 символів.",
    repairTtnTooLong: "ТТН має містити не більше 64 символів.",
    repairNoteTooLong: "Примітка має містити не більше 2000 символів.",
    repairStepInvalid:
      "Цей крок уже не актуальний — заявку оновлено, перевірте кроки ремонту.",
    repairFailed: "Не вдалося записати крок. Спробуйте ще раз.",

    // --- Відмови API за кодами (TASK-1966, клас TASK-402) ----------------------
    // Один мапер `entities/return/model/return-error.ts` на всі ендпоінти
    // повернень. Жодна з цих відмов не минає від повторного натискання, тож
    // «Спробуйте ще раз» тут немає ніде: називаємо причину й що робити.
    refusalNotFound: "Заявку не знайдено — можливо, її вже видалили.",
    refusalOrderNotFound:
      "Замовлення не знайдено — можливо, його вже видалили.",
    refusalOrderNotReturnable:
      "Повернення оформлюють лише на відправлене або доставлене замовлення. Якщо товар ще не відправили — скасуйте замовлення.",
    refusalItemNotInOrder:
      "Цієї позиції вже немає в замовленні — склад замовлення змінився. Перевірте позиції.",
    // AD-RET-18: друга заявка на ту саму одиницю. Залишок — з відповіді сервера.
    refusalQuantityExceeded: (remaining: number | null) =>
      remaining === null
        ? "Цю позицію вже заявлено в іншій заявці — залишок оновлено, перевірте кількості."
        : `Цю позицію вже заявлено в іншій заявці — для повернення лишилось ${remaining} шт.`,
    refusalTransitionInvalid:
      "Заявка вже змінилася — сторінку оновлено, перевірте її стан.",
    refusalRestockRequiresReceived:
      "Повернути товар на склад можна лише на кроці «Товар отримано» — заявку оновлено.",
    refusalUseDecision:
      "Схвалити чи відхилити заявку можна лише рішенням — оберіть його в картці «Рішення».",
    // R2 (TASK-2046): гроші за заявкою — журнал виплат і «до повернення».
    refusalRefundDerived:
      "«Гроші повернуто» ставиться само, коли виплати покриють суму до повернення — запишіть виплату в картці «Гроші за заявкою». Заявку оновлено.",
    refusalCreditNotRefund:
      "Суму до повернення можна змінити лише за рішенням «Гроші» — рішення вже інше, заявку оновлено.",
    refusalCreditAboveComputed:
      "Суму можна лише зменшити — вона більша за вартість повернених позицій. Заявку оновлено, перевірте суму.",
    refusalCreditBelowPaidOut:
      "За заявкою вже виплатили більше, ніж нова сума. Щоб зменшити ще — спершу сторнуйте виплату. Заявку оновлено.",
    refusalForbidden:
      "У вас немає права змінювати повернення — зміну не збережено. Попросіть власника магазину надати доступ.",

    // Внутрішні примітки зберігаються окремо, на будь-якому статусі — відтоді як
    // «Схвалити / Відхилити» стали рішенням, кроку для них може й не бути.
    notesSave: "Зберегти примітки",
    notesSaved: "Примітки збережено.",
    notesSaveFailed: "Не вдалося зберегти примітки. Спробуйте ще раз.",

    // --- «Заміна із заліком» (TASK-2049) -------------------------------------
    replacementHeading: "Заміна",
    replacementCreate: "Створити замовлення на заміну",
    replacementCreateHint:
      "Нове замовлення на того самого покупця: сума повернення зарахується в його оплату.",
    replacementOrderLabel: "Замовлення на заміну:",
    replacementNone: "Замовлення на заміну ще не створено.",
    nextReceivedReplacement: (hasOrder: boolean) =>
      hasOrder
        ? "Товар отримано. Заміну оформлено окремим замовленням — посилання в картці «Заміна»."
        : "Товар отримано. Гроші за заміною не повертають: створіть замовлення на заміну в картці «Заміна» — сума повернення піде в його оплату.",
    creditReplacement: "залік на заміну",
    decideReplacementExists:
      "За цією заявкою вже створено замовлення на заміну — рішення більше не змінюється.",
  },

  // --- Operator-created (phone) orders (TASK-341) ------------------------------
  orderCreate: {
    customerHeading: "Клієнт",
    // An operator-created order either belongs to an existing account or to a
    // walk-in whose contact was taken over the phone. Making that an explicit
    // choice keeps "which of these two do I fill in" off the operator.
    modeAccount: "Існуючий акаунт",
    modeGuest: "Без акаунта (за телефоном)",
    modeAria: "Кому належить замовлення",
    // TASK-426 removed `userId` / `userIdPlaceholder` / `userIdHint` /
    // `userIdInvalid`: the field they labelled asked an operator to paste a
    // customer's UUID, and the hint told them to go to another screen and copy it.
    // The customer picker replaced it — see `customerSearch*` at the end of this
    // block. The keys are gone rather than left unused, because a dictionary that
    // still tells operators to copy an ID describes a panel that no longer exists.
    contactName: "Імʼя",
    // TASK-2398: the client's surname is its own field — it used to be guessed
    // from one «Імʼя» box, and a one-word name left the order unplaceable.
    contactLastName: "Прізвище",
    contactEmail: "Електронна пошта",
    contactPhone: "Телефон",
    contactNameInvalid: "Вкажіть імʼя клієнта.",
    // `GuestContactDto.name` is both names joined, `@MaxLength(120)`.
    contactNameTooLong: (max: number) =>
      `Імʼя та прізвище разом — не більше ${max} символів.`,
    contactEmailInvalid: "Вкажіть коректну електронну пошту.",
    contactPhoneInvalid: "Вкажіть коректний номер телефону.",

    addressHeading: "Доставка",
    addressFirstName: "Імʼя",
    addressLastName: "Прізвище",
    addressPhone: "Телефон",
    addressCity: "Місто",
    addressAddress1: "Відділення / адреса",
    addressPostalCode: "Індекс",
    addressRequired: "Обовʼязкове поле.",

    itemsHeading: "Товари",
    itemsSearchPlaceholder: "Пошук товару за назвою…",
    itemsSearchAria: "Пошук товару для замовлення",
    itemsSearching: "Пошук…",
    itemsNoResults: "Товарів не знайдено.",
    itemsAdd: "Додати",
    itemsAddAria: (name: string) => `Додати «${name}» до замовлення`,
    itemsRemoveAria: (name: string) => `Прибрати «${name}» із замовлення`,
    itemsQtyAria: (name: string) => `Кількість «${name}»`,
    itemsEmpty: "Додайте хоча б один товар.",
    // No price field anywhere, on purpose: an operator-created order is still a
    // sale at the shop's price. Prices come from the live catalogue.
    itemsPriceHint:
      "Ціни беруться з каталогу на момент створення — вручну їх не змінюють.",

    paymentHeading: "Оплата й примітки",
    paymentMethod: "Спосіб оплати",
    paymentMethodAria: "Спосіб оплати замовлення",
    notes: "Примітка клієнта",
    notesPlaceholder: "Побажання клієнта…",
    internalNotes: "Внутрішні примітки",
    internalNotesPlaceholder: "Нотатка для команди…",
    // TASK-794 — the limits are `CreateManualOrderDto` (@MaxLength 500 / 2000).
    // Shown under the field: a blocked submit with no visible reason is a button
    // that silently does nothing.
    notesTooLong: "Не більше 500 символів.",
    internalNotesTooLong: "Не більше 2000 символів.",

    submit: "Створити замовлення",
    cancel: "Скасувати",
    success: "Замовлення створено.",
    failed: "Не вдалося створити замовлення. Спробуйте ще раз.",
    // 400 from the backend covers "no customer identified", "product
    // unavailable" and "stock is short" — all things the operator can fix.
    failedBadRequest:
      "Замовлення не створено: перевірте клієнта, товари та наявність на складі.",

    // --- Посилання для покупця одразу після створення (TASK-484) --------------
    // Замовлення створене, і перше, що потрібно операторові, який ще на лінії, —
    // кинути покупцеві посилання. Тому після успіху ми НЕ переходимо одразу на
    // картку: сирий токен існує лише в цій відповіді, і перехід його втратив би.
    createdHeading: "Замовлення створено",
    createdNumber: (number: string) => `Номер замовлення: #${number}`,
    createdLinkIntro:
      "Надішліть покупцеві це посилання — він побачить своє замовлення без реєстрації.",
    createdLinkOnce:
      "Посилання показується один раз. Скопіюйте його зараз — відновити цей самий лінк неможливо, лише видати нове з картки замовлення.",
    createdEmailSent:
      "Лист із цим посиланням також надіслано на вказану пошту.",
    // STORE_CLIENT_URL не налаштовано — токен видано, але URL зібрати нема з чого.
    createdLinkUnavailable:
      "Адресу вітрини не налаштовано, тому посилання не створено. Видати його можна з картки замовлення після налаштування.",
    createdOpenOrder: "Відкрити замовлення",

    // --- Customer picker (TASK-426) --------------------------------------------
    // Nobody knows a customer's UUID. The field used to ask for one outright, and
    // the hint told the operator to go to another page and copy it.
    customerSearchLabel: "Клієнт",
    customerSearchPlaceholder: "Пошук за іменем, прізвищем або поштою…",
    customerSearchAria: "Пошук клієнта для замовлення",
    customerSearchHint:
      "Знайдіть клієнта за іменем, прізвищем або електронною поштою — ID вводити не потрібно.",
    customerSearching: "Пошук…",
    customerNoResults: "Клієнтів не знайдено.",
    // A failed lookup is not an empty one: «не знайдено» blames the operator's
    // spelling for our own outage — the storefront defect of TASK-402.
    customerSearchFailed:
      "Не вдалося виконати пошук клієнтів. Спробуйте ще раз.",
    customerPick: "Вибрати",
    customerPickAria: (name: string) => `Вибрати клієнта ${name}`,
    customerChange: "Змінити клієнта",
    customerNoName: "Без імені",
    customerInactive: "Деактивовано",
    // The API refuses an order for a deactivated account (403), so say so here
    // rather than after the operator has filled in the whole form.
    customerInactiveHint:
      "Акаунт деактивовано — оформити на нього замовлення не можна.",
    customerRequired: "Виберіть клієнта зі списку.",
    customerSelectedHint:
      "Імʼя, прізвище й телефон заповнено з картки клієнта — за потреби змініть їх.",

    // --- Phone (TASK-426) ------------------------------------------------------
    // Says «будь-яка країна» out loud, because the operator's own form used to
    // refuse a +48 number the API accepts. A phone order is taken from whoever
    // is on the line — roaming and border-region numbers included (TASK-338,
    // rule restated by the owner 2026-09-10).
    phoneHint:
      "Наприклад: +380 50 123 4567. Приймаємо номер будь-якої країни — від 9 до 15 цифр.",
    // The API made email optional for an operator-created order (TASK-426) — say
    // so, or the operator invents an address to get past a required field.
    contactEmailOptional:
      "Необовʼязково: якщо пошти немає, залиште порожнім — зв'язок за телефоном.",

    // --- Nova Poshta directory (TASK-426) --------------------------------------
    cityPlaceholder: "Почніть вводити назву міста",
    citySearchAria: "Пошук міста в довіднику Нової Пошти",
    warehousePlaceholder: "Оберіть відділення або введіть адресу",
    warehouseSearchAria: "Пошук відділення в довіднику Нової Пошти",
    warehouseHint: "Спершу оберіть місто, щоб побачити відділення Нової Пошти.",
    npSearching: "Пошук…",
    npEmpty: "Нічого не знайдено.",
    // Nova Poshta refuses keyless calls in production, so this is the NORMAL state
    // of a deployment without an NP key: both fields stay free text and the order
    // still goes through. Never a blocker — an operator has a customer on the line.
    npUnavailable:
      "Довідник Нової Пошти недоступний — введіть місто та відділення вручну.",
    npPickAria: (name: string) => `Вибрати «${name}»`,
    npPicked: "Обрано з довідника Нової Пошти.",

    // --- Нове замовлення за макетом (хвиля 198, TASK-1047, Н1–Н4) ------------
    createIntro:
      "Склад не редагується після створення — перевірте позиції перед збереженням.",
    sameRecipient: "Одержувач — той самий клієнт",
    sameRecipientHint:
      "Інший одержувач? Зніміть позначку — з'являться ім'я, прізвище й телефон одержувача.",
    methodOnDelivery: "Оплата при отриманні",
    methodOnline: "Картка онлайн",
    methodInstallments: "Оплата частинами",
    // R2: лише для замовлень з адмінки — вітрина цей спосіб не пропонує.
    methodBankTransfer: "Переказ на рахунок ФОП",
    // Після правила під полем приміток: скільки символів зараз.
    tooLongNow: (count: number) => `Зараз ${count}.`,
    itemSku: (sku: string) => `SKU ${sku}`,
    itemFree: (count: number) => `вільно ${count} шт`,
    itemNoStock: "Немає вільного залишку",
    itemPerUnit: (price: string) => `${price} за шт`,
    itemsQtyDecrease: (name: string) => `Менше «${name}»`,
    itemsQtyIncrease: (name: string) => `Більше «${name}»`,
    // 400 від API біля позиції (Н3).
    lineStockGone: (count: number) =>
      `Поки ви оформлювали, залишок закінчився: вільно ${count} шт. Приберіть позицію або зменште кількість.`,
    lineUnavailable: "Товар більше не продається. Приберіть позицію.",
    // Липкий «Підсумок»
    summaryHeading: "Підсумок",
    summaryPositions: "Позицій",
    summaryPositionsValue: (count: number) => `${count} шт`,
    summaryGoods: "Товари",
    summaryDelivery: "Доставка",
    // B-13: Нову Пошту покупець оплачує у відділенні — у «Разом» її немає.
    summaryDeliveryValue: "за тарифом НП, оплата у відділенні",
    summaryTotal: "Разом",
    summaryChecklistAria: "Що вже заповнено",
    fieldForms: ["поле", "поля", "полів"],
    errorsTitle: (countLabel: string) => `Перевірте ${countLabel}`,
    serverErrorTitle: "Замовлення не створено",
    serverErrorLine:
      "Одна позиція вже недоступна — див. «Товари». Інші дані збережено у формі.",
    // `serverErrorFields` stood here until TASK-1984: a refused field now says
    // so under itself and in «Перевірте N полів» — a third line was a duplicate.
    // TASK-1973: оператор обирає спосіб доставки (раніше — лише НП).
    deliveryMethodAria: "Спосіб доставки",
    deliveryNpCityRequired:
      "Оберіть місто зі списку Нової Пошти. Якщо довідник недоступний — оберіть «Інша доставка».",
    deliveryPickupLabel: "Пункт самовивозу",
    deliveryPickupRequired: "Оберіть пункт самовивозу.",
    deliveryPickupNone:
      "Немає активних пунктів самовивозу — їх додають у «Налаштування → Доставка».",
    // TASK-1019: «Інша доставка» — вартість, узгоджена з клієнтом.
    shippingCostLabel: "Узгоджена вартість доставки, ₴",
    shippingCostHint:
      "Необовʼязково. Порожньо — вартість уточнить оператор пізніше. Введена сума додається до «Разом».",
    shippingCostInvalid:
      "Вкажіть суму від 0 до 100 000 ₴, не більше двох знаків після коми.",
    // TASK-1808: «Підсумок» за обраним способом.
    summaryDeliveryFree: "безкоштовно",
    summaryDeliveryPending: "узгодить оператор",
    // TASK-1021 → TASK-1973: матриця доставка × оплата за обраним способом.
    paymentNotForMethod:
      "Картка онлайн і оплата частинами недоступні для «Іншої доставки»: її вартість узгоджує оператор. Оберіть оплату при отриманні або переказ на рахунок ФОП.",

    // --- «Створити копію» (TASK-2048, B-12 тема 7) ---------------------------
    copyHeading: (number: string) => `Копія замовлення ${number}`,
    copyIntro:
      "Покупця, доставку й позиції перенесено з оригіналу за поточними цінами каталогу. Промокод не копіюється. Змініть, що потрібно.",
    copyLoading: "Завантажуємо замовлення, з якого робимо копію…",
    copyLoadFailed:
      "Не вдалося завантажити замовлення для копії. Оновіть сторінку або створіть замовлення з нуля.",
    copyCancelOriginal: (number: string) =>
      `Скасувати ${number} — замінено цією копією`,
    copyCancelHint:
      "Скасування й створення копії — одна дія: товар оригіналу спершу повертається на склад, тож остання одиниця перейде в копію.",
    copyHeld: (amount: string) =>
      `Уже сплачено за оригіналом: ${amount}. Після скасування ця сума (не більше за суму копії) перейде в копію записом «Залік».`,
    copyDroppedTitle: "Не все вдалося перенести",
    copyDroppedLine: (name: string, requested: number, copied: number) =>
      copied > 0
        ? `${name}: було ${requested} шт., у наявності лише ${copied} — перенесено ${copied}`
        : `${name}: ${requested} шт. не перенесено`,
    copyDropReasons: {
      DELETED: "товар видалено",
      INACTIVE: "товар знято з продажу",
      OUT_OF_STOCK: "немає в наявності",
      CLAMPED: "менше в наявності",
    },
    copyOriginalGone:
      "Оригінал уже відправлено або скасовано — скасувати його разом із копією не можна. Зніміть галочку або оновіть сторінку.",
    copyCustomerChanged:
      "Копія, яка скасовує оригінал або переносить його оплату, має бути на того самого покупця. Поверніть покупця з оригіналу або створіть нове замовлення.",
    // TASK-2442: a line short with nothing left (or a race whose count is unknown).
    lineSoldOut: "Поки ви оформлювали, товар закінчився. Приберіть позицію.",

    // --- «Заміна із заліком» (TASK-2049) -------------------------------------
    replacementReturnLink: "Заміна за поверненням",
    replacementOriginalLink: (number: string) => `замовлення ${number}`,
    replacementIntro:
      "Покупця й доставку перенесено з оригіналу, позиції — повернені товари за поточними цінами каталогу. Сума повернення зарахується в оплату цього замовлення записом «Залік».",
    replacementLoading: "Завантажуємо повернення, за яким робимо заміну…",
    replacementLoadFailed:
      "Не вдалося завантажити повернення для заміни. Оновіть сторінку або поверніться до заявки.",
    replacementExists:
      "За цим поверненням уже створено замовлення на заміну. Відкрийте заявку — посилання на нього там.",
    replacementNotReplaceable:
      "За цим поверненням не можна створити заміну: потрібне рішення «Заміна» і статус «Схвалено» або «Товар отримано».",
    replacementBackToReturn: "До заявки на повернення",
    replacementCustomerChanged:
      "Замовлення на заміну має бути на того самого покупця, що й оригінал. Поверніть покупця з оригіналу.",
    summaryOffset: "Залік з повернення",
    summaryToPay: "До сплати",
    replacementCheaper:
      "Заміна дешевша за суму повернення — такий варіант поки не підтримується. Оберіть товар за ту саму або вищу ціну або змініть рішення заявки на «Гроші».",
  },

  // --- Users (TASK-115) -------------------------------------------------------
  users: {
    metaTitle: "Клієнти — Адмін",
    metaTitleDetail: (id: string) => `Клієнт ${id} — Адмін`,
    heading: "Клієнти",
    // TASK-480. Заголовок і підпис більше не обіцяють «усіх користувачів»: із
    // TASK-476 `GET /api/users` віддає лише CUSTOMER, а службові акаунти живуть
    // у власному розділі. Підпис прямо каже, куди йти по співробітника, бо саме
    // цього не знайшов власник на прогоні 2026-08-27.
    intro:
      "Тут лише покупці. Службові акаунти — адміністратори й менеджери — живуть у розділі «Співробітники»: там же їх створюють і там же видають права.",
    // Лише те, що шукає `GET /api/users`: пошта, ім'я, прізвище. Телефон — ні
    // (хвіст API), тож плейсхолдер його не обіцяє.
    searchPlaceholder: "Ім'я, прізвище або пошта…",
    searchAria: "Пошук клієнтів",
    roleCustomer: "Клієнт",
    roleAdmin: "Адміністратор",
    filterStatusAria: "Фільтр за статусом",
    loadError: "Не вдалося завантажити клієнтів. Спробуйте ще раз.",
    // `allStatuses`, `empty`, `colEmail`, `colName` stood here until wave 198:
    // the status select became quick views + «Фільтри», the one empty sentence
    // became two (К3), and name + email share the «Клієнт» column (К1).
    colStatus: "Статус",
    colJoined: "Зареєстровано",
    back: "← Клієнти",
    accountStatus: "Доступ до акаунта",
    accountActive:
      "Акаунт активний, клієнт може входити й замовляти зі своїм кабінетом.",
    accountInactive:
      "Акаунт деактивовано: клієнт не може увійти в кабінет на сайті. Замовлення, відгуки й нотатки лишилися.",
    accountMetadata: "Метадані акаунта",
    fieldEmail: "Електронна пошта",
    // `fieldFullName` and `fieldMemberSince` («Учасник з», which repeated
    // «Створено») left with the profile grid — the header says both (К4).
    fieldPhone: "Телефон",
    fieldUserId: "ID користувача",
    fieldCreated: "Створено",
    fieldUpdated: "Останнє оновлення",
    loadOneError: "Не вдалося завантажити клієнта. Спробуйте ще раз.",
    // --- Customer card (TASK-252) ---------------------------------------------
    // «оплачені», а не «доставлені», як на артборді: `ltv` з API — сума
    // оплачених замовлень (PAID). Підпис каже те, що рахує сервер.
    cardLtv: "Сума покупок · оплачені",
    cardOrderCount: "Замовлень",
    cardRecentOrders: "Замовлення",
    cardViewAllOrders: "Усі замовлення клієнта →",
    cardNoOrders: "Замовлень ще немає.",
    cardReviews: "Відгуки",
    cardNoReviews: "Відгуків ще немає.",
    cardReviewPending: "На модерації",
    cardReviewApproved: "Опубліковано",
    // TASK-446: a third state, because the review text now survives its own
    // rejection. The old two-state badge was driven by `isActive`, which the
    // backend dropped: a rejected review simply vanished from the card, so
    // «ще не читали» and «прочитали й відхилили» looked identical — both absent.
    cardReviewRejected: "Текст відхилено",
    cardCoupons: "Використані купони",
    cardNoCoupons: "Купони ще не використовувались.",
    cardMessages: "Звернення (за email)",
    cardNoMessages: "Звернень ще немає.",
    cardMessageNoTopic: "Без теми",
    // TASK-479. Повна картка переїхала під окреме право `customers:card`, бо
    // право «Картки клієнтів» купувало одразу дві різні речі: контакти, щоб
    // передзвонити, і всю історію покупок із сумами, відгуками й текстами
    // звернень. Без нового права екран НЕ робить запит — інакше 403 перетворився
    // б на червоний банер «не вдалося завантажити», тобто «сторінка зламана»
    // замість «цього вам не видавали». Це різні проблеми з різними рішеннями.
    cardPermissionRequired:
      "Історію покупок, відгуки та звернення цього клієнта показуємо лише з правом " +
      "«Повна картка». Контакти для дзвінка — вище. За правом зверніться до власника магазину.",

    // --- Account management, shared by /users and /staff (TASK-317 / TASK-480) -
    //
    // The «Новий співробітник» copy lived here until TASK-480 and now lives in
    // `dict.staff` with the wizard that replaced the dialog. What stays is what
    // BOTH screens still use: the role vocabulary (`roleLabel`), the role-change
    // control (promoting a shopper happens on the customer card), the password
    // rule and the delete dialog.
    roleManager: "Менеджер",
    roleUnknown: (role: string) => `Роль: ${role}`,
    passwordHint:
      "Мінімум 8 символів, з великою літерою, малою літерою та цифрою. Передайте його працівнику особисто — він зможе змінити пароль у своєму профілі.",
    passwordWeak:
      "Пароль має містити щонайменше 8 символів, велику й малу літери та цифру",

    staffHeading: "Керування акаунтом",

    roleChangeLabel: "Роль співробітника",
    roleChangeAria: "Змінити роль користувача",
    roleChangeSubmit: "Змінити роль",
    roleChangeToastDone: (role: string) => `Роль змінено на «${role}»`,
    roleChangeToastFailed: "Не вдалося змінити роль",
    roleChangeSelf: "Не можна змінити власну роль.",
    roleChangeHint:
      "Після зміни ролі всі активні сесії користувача завершуються — йому доведеться увійти знову.",
    // `rolePermissionsHint` / `rolePermissionsLink` stood here until TASK-475.
    // TASK-406 added them to explain that rights were attached to the role rather
    // than the person, and to point at the screen that edited them. Neither
    // statement is true any more, and that screen no longer exists.

    passwordResetHeading: "Скинути пароль",
    passwordResetDescription:
      "Задає новий пароль для цього акаунта. Усі активні сесії буде завершено, а тимчасове блокування після невдалих спроб входу — знято.",
    passwordResetNew: "Новий пароль",
    passwordResetSubmit: "Скинути пароль",
    passwordResetToastDone: "Пароль скинуто",
    passwordResetToastFailed: "Не вдалося скинути пароль",

    deleteHeading: "Видалити акаунт",
    deleteDescription: (email: string) =>
      `Акаунт ${email} буде позначено як видалений: клієнт більше не зможе увійти, але його замовлення та історія залишаться. Дію не можна скасувати з панелі.`,
    deleteConfirm: "Так, видалити акаунт",
    deleteToastDone: "Акаунт видалено",
    deleteToastFailed: "Не вдалося видалити акаунт",
    deleteSelf: "Не можна видалити власний акаунт.",

    // --- Operator email change (TASK-396) -------------------------------------
    // The customer lost their inbox and asked for help. Owner-only. The copy has
    // to say the three things the operator would otherwise assume wrongly: the
    // new address is NOT confirmed by this, the customer is signed out
    // everywhere, and the reason is written into the journal.
    changeEmailOpen: "Змінити email для входу…",
    changeEmailHeading: "Змінити email для входу",
    changeEmailDescription: (email: string) =>
      `Зараз клієнт входить з адресою ${email}. Нова адреса стане адресою для входу одразу, але НЕ буде підтвердженою: на неї піде лист із посиланням. Усі сеанси клієнта буде завершено.`,
    changeEmailNew: "Нова адреса",
    changeEmailReason: "Причина звернення",
    changeEmailReasonHint:
      "Хто звернувся і як ви переконалися, що це власник акаунта. Запишеться в журнал дій.",
    changeEmailSubmit: "Змінити email",
    changeEmailToastDone:
      "Email змінено — на нову адресу надіслано лист для підтвердження",
    changeEmailToastFailed: "Не вдалося змінити email",
    changeEmailInvalid: "Вкажіть коректну адресу",
    changeEmailSame: "Це вже поточна адреса клієнта",
    // TASK-1984: the API's 409 — the address belongs to another account.
    changeEmailTaken: "Ця адреса вже належить іншому акаунту",
    changeEmailReasonRequired: "Опишіть причину — щонайменше 5 символів",

    // `lastAdminRefusal` stood here until TASK-480, unreferenced since TASK-476:
    // «останній адміністратор» stopped being the invariant the API defends. What
    // it defends now is stronger and differently worded — the owner exists
    // always, and the server's own refusal is surfaced verbatim.

    // --- Email confirmation (TASK-430 / AD-CRM-04) ----------------------------
    // `emailVerifiedAt` has been on the wire since TASK-342 and the panel showed
    // nothing, so «цей клієнт не отримує наших листів» was invisible to the person
    // fielding the phone call about it. A timestamp, not a boolean, because
    // "verified WHEN" is what answers the support question.
    emailVerified: "Пошта підтверджена",
    emailNotVerified: "Пошта не підтверджена",
    emailVerifiedAt: (date: string) => `Підтверджено ${date}`,
    // Honest about what null means: every account created before verification
    // existed is null too, so this is "we do not know", not "they refused".
    emailNotVerifiedHint:
      "Адреса не проходила підтвердження. Це нормально для акаунтів, створених до " +
      "запуску підтвердження пошти, — але якщо клієнт не отримує листів, перевіряйте " +
      "адресу саме тут.",

    // --- Customer notes (TASK-430) --------------------------------------------
    notesHeading: "Нотатки",
    notesIntro:
      "Службовий журнал для команди — клієнт цих записів не бачить. Нотатки лише " +
      "додаються: щоб уточнити попередню, напишіть нову.",
    notesEmpty: "Нотаток ще немає.",
    notesLoadError: "Не вдалося завантажити нотатки. Спробуйте ще раз.",
    notesAddLabel: "Нова нотатка",
    notesAddPlaceholder: "Що важливо знати про цього клієнта?",
    notesAddSubmit: "Додати нотатку",
    notesToastAdded: "Нотатку додано",
    notesToastFailed: "Не вдалося додати нотатку",
    notesAuthorUnknown: "Автор невідомий",
    // Count-free grammar on purpose. `Залишилось ${left} символів` renders
    // «Залишилось 1 символів» and «Залишилось 3 символів» — wrong for two of the
    // three Ukrainian plural classes, on a counter that appears on every long
    // note. The colon form is grammatical for every value without a
    // `Intl.PluralRules` table to maintain, and it is how the neighbouring
    // counters in this file already read («Вибрано: 3», «Активних елементів: 1»,
    // «Показано останні…»). Hand-rolled plural tables are what
    // `shared/lib/format/formatDate.ts` refuses to have; this avoids needing one.
    notesCharsLeft: (left: number) => `Залишилось символів: ${left}`,
    notesTooLong: (max: number) =>
      `Нотатка не може бути довшою за ${max} символів`,
    notesTruncated: (shown: number, total: number) =>
      `Показано останні ${shown} з ${total} нотаток.`,

    lockoutHeading: "Блокування входу",
    lockoutUnavailable:
      "Після кількох невдалих спроб входу акаунт тимчасово блокується й розблоковується сам.",

    // --- Wave 198, UsersProposal К1–К8 (TASK-1058) ----------------------------
    viewAll: "Усі",
    viewActive: "Активні",
    viewInactive: "Неактивні",
    itemForms: ["клієнт", "клієнти", "клієнтів"],
    summaryFound: "Знайдено",
    sortCreatedDesc: "зареєстровано, нові зверху",
    sortCreatedAsc: "зареєстровано, старі зверху",
    sortEmailAsc: "пошта, А→Я",
    sortEmailDesc: "пошта, Я→А",
    viewDefault: "Стандартний",
    filterStatus: "Статус",
    filtersApply: "Показати клієнтів",
    chipStatus: (label: string) => `Статус: ${label}`,
    colCustomer: "Клієнт",
    colPhone: "Телефон",
    rowOpen: "Відкрити",
    emptyAllTitle: "Клієнтів ще немає",
    emptyAllBody:
      "Вони з'являться тут після першої реєстрації на сайті. Гості, що замовляють без реєстрації, у цьому списку не показуються — їх видно в замовленнях.",
    emptyStatusTitle: (active: boolean) =>
      active ? "Немає активних клієнтів" : "Немає неактивних клієнтів",
    emptyStatusBody: (label: string) =>
      `За фільтром «Статус: ${label}» нікого не знайдено.`,
    emptyReset: "Скинути фільтри",
    customerSince: (date: string) => `клієнт з ${date}`,
    cardReviewsCount: "Відгуків",
    cardLastOrder: "Останнє замовлення",
    metaId: "ID",
    copyId: "Скопіювати",
    copyIdDone: "Скопійовано",
    copyIdFailed: "Не вдалося скопіювати — виділіть ID вручну",
    copyIdAria: "Скопіювати ID клієнта",
    deleteOpen: "Видалити акаунт…",
    // `lockedUntil` / `failedLoginAttempts` віддає API — тож панель каже, чи
    // заблоковано вхід просто зараз, а не «поки не показує», як на артборді.
    lockoutLockedUntil: (dateTime: string) =>
      `Зараз вхід заблоковано до ${dateTime}.`,
    lockoutNone: "Зараз вхід не заблоковано.",
    lockoutAttempts: (count: number) => `Невдалих спроб поспіль: ${count}`,
    colOrderNumber: "№",
  },

  // The `permissionsMatrix` block lived here until TASK-475. It was the copy for
  // a screen that edited ROLE permissions, and both the screen and the API behind
  // it are gone — rights belong to a person now. The new wording ships with
  // /staff (TASK-480); a stale block would only be copied by whoever writes it.

  // --- Співробітники, до хвилі 198 «Персонал» (TASK-480, план 181, B-3 №3, №5) -
  //
  // Один екран замість трьох кроків у різних місцях. На прогоні 2026-08-27
  // власник не знайшов, як завести менеджера: акаунт створювався на `/users`,
  // права видавалися на `/settings/permissions`, і видавалися вони РОЛІ. Тут
  // найм, шаблон і галочки — один прохід, а рівень доступу підписаний словами,
  // а не виводиться з ролі читачем.
  staff: {
    metaTitle: "Співробітники — Адмін",
    metaTitleDetail: (name: string) => `${name} — Співробітники — Адмін`,
    metaTitleTemplates: "Шаблони прав — Адмін",
    heading: "Співробітники",
    intro:
      "Службові акаунти магазину. Рівень визначає, ким людина може керувати; права менеджера — рівно ті галочки, які йому поставили.",
    back: "← Співробітники",

    searchPlaceholder: "Ім'я або пошта…",
    searchAria: "Пошук співробітників",
    filterLevelAria: "Фільтр за рівнем",
    filterStatusAria: "Фільтр за статусом",

    loadError: "Не вдалося завантажити співробітників. Спробуйте ще раз.",
    loadOneError:
      "Не вдалося завантажити картку співробітника. Спробуйте ще раз.",
    empty: "Немає службових акаунтів за поточними фільтрами.",
    emptyAll: "Службових акаунтів ще немає. Додайте першого співробітника.",

    colPerson: "Співробітник",
    colLevel: "Рівень",
    colPermissions: "Права",
    colLastSeen: "Останній вхід",
    colStatus: "Статус",
    lastSeenNever: "ще не входив",

    // Рівні — слова, а не числа. Число (`level`) рахує сервер, підпис читає
    // людина; будь-яка спроба вивести рівень із ролі в браузері — це друга
    // копія правила, яка колись розійдеться з першою.
    levelOwner: "Власник",
    levelAdmin: "Адміністратор",
    levelManager: "Менеджер",
    levelCustomer: "Клієнт",
    levelUnknown: (level: number) => `Рівень ${level}`,

    // Рішення 5: верхньої межі для адмінів немає — натомість їх видно завжди.
    fullAccessHeading: (count: number) =>
      `Повний доступ ${count === 1 ? "має" : "мають"} ${count} ${personForm(count)}`,
    fullAccessNone:
      "Повного доступу не має ніхто — це помилка стану, зверніться до розробника.",
    fullAccessLoadError: "Не вдалося порахувати, хто має повний доступ.",

    // --- Майстер «Додати співробітника» ---------------------------------------
    create: "Додати співробітника",
    createHeading: "Додати співробітника",
    createDescription:
      "Доступ до панелі магазину. Клієнти реєструються самі на вітрині — тут додаються лише адміністратори й менеджери.",
    fieldEmail: "Електронна пошта",
    fieldPassword: "Початковий пароль",
    fieldFirstName: "Ім'я",
    fieldLastName: "Прізвище",
    fieldLevel: "Рівень доступу",
    levelManagerOption: "Менеджер — лише те, що йому видали",
    levelAdminOption: "Адміністратор — повний доступ до всього",
    // Заступника ADMIN не пропонуємо взагалі: `assertMayAssign` на сервері
    // строго більший, тож вибір закінчився б 403 без жодного пояснення.
    levelAdminOwnerOnly:
      "Призначати адміністраторів може лише власник магазину.",
    next: "Далі",
    prev: "Назад",
    createSubmit: "Створити співробітника",
    createToastDone: (email: string) => `Акаунт ${email} створено`,
    createToastFailed: "Не вдалося створити акаунт",
    createPermissionsFailed:
      "Акаунт створено, але права зберегти не вдалося. Відкрийте картку і поставте галочки ще раз.",
    emailTaken: "Такий email уже зареєстрований.",
    emailInvalid: "Введіть коректну електронну пошту",

    // --- Шаблони --------------------------------------------------------------
    templatesNav: "Шаблони прав",
    templatesHeading: "Шаблони прав",
    templatesIntro:
      "Готові набори прав для типових ролей: «Оператор замовлень», «Контент-менеджер». Шаблон застосовується КОПІЄЮ.",
    // Речення, яке тут головне. Модель «копія, а не лінк» ламається в голові
    // саме на правці шаблону, тому напис стоїть у діалозі редагування, а не
    // десь у довідці.
    templatesCopyRule:
      "Редагування шаблону НЕ змінює прав тих, хто вже працює: при застосуванні права копіюються людині. Щоб змінити доступ конкретній людині, відкрийте її картку.",
    templatesEmpty:
      "Шаблонів ще немає. Створіть перший — далі найм піде в один клік.",
    templatesLoadError: "Не вдалося завантажити шаблони. Спробуйте ще раз.",
    templateColName: "Назва",
    templateColPermissions: "Прав у наборі",
    templateColUpdated: "Оновлено",
    templateCreate: "Створити шаблон",
    templateCreateHeading: "Новий шаблон прав",
    templateEditHeading: "Редагування шаблону",
    templateName: "Назва",
    templateDescription: "Для чого цей шаблон",
    templateNameRequired: "Вкажіть назву шаблону",
    // TASK-1984: the DTO's @MinLength(2) / @MaxLength(100), and the 409.
    templateNameLength: "Назва — від 2 до 100 символів",
    templateNameTaken: "Шаблон з такою назвою вже є",
    templateDescriptionTooLong: "Опис — не довше 500 символів",
    templateToastCreated: (name: string) => `Шаблон «${name}» створено`,
    templateToastSaved: (name: string) => `Шаблон «${name}» збережено`,
    templateToastFailed: "Не вдалося зберегти шаблон",
    templateDeleteHeading: "Видалити шаблон",
    templateDeleteDescription: (name: string) =>
      `Шаблон «${name}» буде видалено. Права людей, яким його вже застосовували, не зміняться — вони давно є копією.`,
    templateDeleteConfirm: "Так, видалити шаблон",
    templateToastDeleted: "Шаблон видалено",
    templateToastDeleteFailed: "Не вдалося видалити шаблон",
    templateNoneOption: "Без шаблону — поставлю галочки сам",
    templateApplyLabel: "Застосувати шаблон",
    templateApplyAria: "Оберіть шаблон прав",
    templateApplySubmit: "Застосувати",
    templateApplyHint:
      "Застосування ЗАМІНИТЬ поточний набір прав цієї людини копією шаблону. Після цього галочки можна доналаштувати.",
    templateApplyToastDone: (name: string) => `Застосовано шаблон «${name}»`,
    templateApplyToastFailed: "Не вдалося застосувати шаблон",
    templateMatch: (name: string) => `Набір збігається з шаблоном «${name}»`,

    // --- Картка співробітника -------------------------------------------------
    tabPermissions: "Права",
    tabAccount: "Акаунт",
    permissionsHeading: "Права цієї людини",
    permissionsIntro:
      "Права видаються людині, а не ролі. Знята галочка — це відкликання: воно діє з наступного ж запиту цієї людини.",
    permissionsLoadError: "Не вдалося завантажити права. Спробуйте ще раз.",
    // Порожня сітка в адміна не означає «нічого не може» — вона означає, що
    // рядків йому не потрібно. Без цього напису екран бреше найгіршим чином.
    holdsEverythingHeading: "Повний доступ за рівнем",
    holdsEverythingHint:
      "Ця людина проходить будь-яку перевірку прав за своїм рівнем, тому окремі галочки їй не видаються і порожній список нижче нічого не означає. Щоб обмежити доступ, знизьте рівень до менеджера.",
    permissionsCount: (count: number) => `Прав видано: ${count}`,
    permissionsFullAccess: "Повний доступ",
    zoneToggleAria: (zone: string) => `Видати всі права зони «${zone}»`,
    zoneExpandAria: (zone: string) => `Розгорнути зону «${zone}»`,
    zoneCollapseAria: (zone: string) => `Згорнути зону «${zone}»`,
    zoneAll: "усі",
    zoneNone: "немає",
    zonePartial: (granted: number, total: number) => `${granted} з ${total}`,
    // Право є в каталозі, але жоден ендпоінт його не вимагає. Галочка, яка
    // нічого не дає, гірша за відсутню: власник ставить «Повертати гроші»,
    // вважає, що повернення делеговано, і через місяці дізнається, що менеджер
    // увесь час отримував 403. Див. `permissions-without-routes.ts`.
    badgeNoRoute: "не діє",
    badgeNoRouteTitle:
      "Це право поки нічого не відкриває: у панелі немає дії, яка його вимагає. Поставити галочку можна, але доступ від цього не з'явиться.",
    permissionsSave: "Зберегти права",
    permissionsSaving: "Збереження…",
    permissionsToastSaved: "Права збережено",
    permissionsToastFailed: "Не вдалося зберегти права",
    permissionsReadOnly:
      "Змінювати права цієї людини ви не можете: керувати можна лише тими, хто нижче за вас.",

    accountHeading: "Керування акаунтом",
    accountReadOnly:
      "Цей акаунт на вашому рівні або вище, тож змінювати його ви не можете. Так само відповість і сервер.",
    accountSelf:
      "Це ваш власний акаунт. Роль, статус і видалення власного акаунта недоступні — інакше вихід із панелі був би незворотним.",

    statusHeading: "Доступ до панелі",
    statusActive: "Акаунт активний, людина може входити в панель.",
    statusInactive: "Акаунт вимкнено, вхід у панель заблоковано.",
    statusDeactivate: "Вимкнути доступ",
    statusActivate: "Увімкнути доступ",
    statusToastActivated: "Доступ увімкнено",
    statusToastDeactivated: "Доступ вимкнено",
    statusToastFailed: "Не вдалося змінити статус",

    passwordResetOpen: "Скинути пароль",

    deleteHeading: "Видалити службовий акаунт",
    deleteDescription: (email: string) =>
      `Акаунт ${email} буде позначено як видалений: людина більше не зможе увійти, а її дії в журналі залишаться. Пошту після цього можна зареєструвати заново.`,
    deleteConfirm: "Так, видалити акаунт",
    deleteToastDone: "Акаунт видалено",
    deleteToastFailed: "Не вдалося видалити акаунт",

    // --- Діалог призначення адміністратора ------------------------------------
    //
    // Сьогодні підтвердження немає взагалі: select — і людина отримала все.
    // Діалог перелічує саме те, що людина ОТРИМУЄ, і те, що зняти це може лише
    // власник, — бо після призначення адміністратора заступник уже не дістане.
    promoteHeading: "Призначити адміністратора?",
    promoteWho: (name: string) => `Ви призначаєте адміністратором: ${name}.`,
    promoteGain1:
      "отримує всі права в панелі — без жодної галочки й назавжди, поки ви їх не знімете;",
    promoteGain2: "читає журнал дій: хто, що і коли змінював у магазині;",
    promoteGain3:
      "повністю керує менеджерами — створює, вимикає, видаляє, видає й забирає права;",
    promoteGain4: "бачить персональні дані клієнтів і фінансові показники.",
    promoteUndo:
      "Зняти адміністратора може лише власник магазину. Заступники одне одного не чіпають.",
    promoteConfirm: "Так, призначити адміністратором",

    // --- Передача власності ---------------------------------------------------
    transferHeading: "Передати власність магазину",
    transferIntro:
      "Власник у магазині рівно один. Після передачі ви станете звичайним адміністратором: більше не зможете призначати адміністраторів і передавати власність.",
    transferTargetHint:
      "Передати можна лише чинному адміністратору з увімкненим доступом.",
    transferTargetLabel: "Новий власник",
    transferPasswordLabel: "Ваш поточний пароль",
    transferPasswordHint:
      "Це єдина дія, яку не можна скасувати повторним входом, тому вона перепитує пароль саме того, хто зараз за клавіатурою.",
    transferSubmit: "Передати власність",
    transferOpen: "Передати власність",
    transferToastDone: (email: string) => `Власність передано: ${email}`,
    transferToastFailed: "Не вдалося передати власність",
    transferWrongPassword: "Пароль не підійшов. Спробуйте ще раз.",
    // TASK-1984: an empty field is not a wrong password.
    transferPasswordRequired: "Вкажіть свій поточний пароль",
    transferSessionsHint:
      "Після передачі сесії обох акаунтів завершаться — вам доведеться увійти знову.",

    // --- Доступ до розділу (TASK-639) -----------------------------------------
    // `staff:read` не видається окремою галочкою (`grantable: false`): персонал
    // — справа власника й заступників, і текст так і каже, замість «попросіть».
    forbidden: "У вас немає доступу до розділу «Співробітники».",
    forbiddenHint:
      "Службові акаунти й права бачать лише власник магазину та його заступники (адміністратори). Окремо це право не видається.",

    // --- Хвиля 198: реєстр, картка й майстер за StaffProposal (TASK-1051, 1059)
    // Реєстр: підсумок, сортування, фільтри у шторці, бейджі за каноном.
    itemForms: ["співробітник", "співробітники", "співробітників"],
    summaryFound: "Знайдено",
    summaryActive: "активних",
    sortCreatedDesc: "додано, нові зверху",
    sortCreatedAsc: "додано, старі зверху",
    sortEmailAsc: "пошта, А→Я",
    sortEmailDesc: "пошта, Я→А",
    viewDefault: "Стандартний",
    filterLevel: "Рівень",
    filterStatus: "Статус",
    filterAll: "Усі",
    filterActive: "Активні",
    filterInactive: "Вимкнені",
    filtersApply: "Показати співробітників",
    chipLevel: (label: string) => `Рівень: ${label}`,
    chipStatus: (label: string) => `Статус: ${label}`,
    permissionsColumn: (count: number) =>
      countLabel(count, ["право", "права", "прав"]),
    statusOff: "Вимкнено",
    rowOpen: "Відкрити",
    cardLastSeen: (value: string) => `Вхід: ${value}`,
    // Смуга «Повний доступ мають 2 особи: Олександр (власник), Олена
    // (адміністратор).» — імена лишаються: питання смуги «хто», не «скільки».
    fullAccessOwner: "власник",
    fullAccessAdmin: "адміністратор",
    fullAccessOff: "вимкнено",
    // Липка панель збереження прав: «Змінено 2 права: + Бачити платежі, − …».
    permissionsChanged: (count: number, list: string) =>
      `Змінено ${countLabel(count, ["право", "права", "прав"])}: ${list}`,

    // Майстер: степер «Хто → Доступ → Вхід». Третій крок на артборді —
    // «Запрошення» листом; листів-запрошень API ще не має (TASK-1059), тож
    // крок чесно називається «Вхід» і просить початковий пароль, як і раніше.
    stepperAria: "Кроки додавання співробітника",
    stepWho: "Хто",
    stepWhoHint: "пошта та ім'я",
    stepAccess: "Доступ",
    stepAccessHint: "рівень і шаблон прав",
    stepAccessConfirm: "рівень «Адміністратор» — підтвердіть",
    stepLogin: "Вхід",
    stepLoginHint: "початковий пароль",
    fieldEmailHint: "Пошта — це логін для входу в панель.",
    fieldTemplate: "Шаблон прав",
    fieldTemplateHint:
      "Шаблон — готовий набір галочок. Нижче його можна доналаштувати, а окремі права змінити й потім, на картці співробітника.",
    adminConfirmLead: "Ви призначаєте адміністратором:",
    adminConfirmTail: "Адміністратор:",
    adminGain1: "отримує всі права в панелі — без жодної галочки;",
    adminGain2: "читає журнал дій;",
    adminGain3: "повністю керує менеджерами;",
    adminGain4: "бачить персональні дані клієнтів і фінансові показники.",
    adminUndo: "Зняти адміністратора може лише власник магазину.",
    loginHeading: "Як людина увійде вперше",
    passwordHandOver:
      "Передасте пароль особисто — людина зможе змінити його у своєму профілі.",
    accessSummary: (level: string, rights: string, template?: string) =>
      template ? `${level} · «${template}», ${rights}` : `${level} · ${rights}`,
  },

  // --- Action log (TASK-318) --------------------------------------------------
  auditLog: {
    metaTitle: "Журнал дій — Адмін",
    heading: "Журнал дій",
    intro:
      "Хто, що і коли змінив у панелі. Записи не редагуються й не видаляються.",
    loadError: "Не вдалося завантажити журнал. Спробуйте ще раз.",
    empty: "Записів ще немає.",
    emptyFiltered: "Немає записів за поточними фільтрами.",
    colWhen: "Коли",
    colWho: "Хто",
    // Wave 198 (Ж1): the column is a sentence now, not a code.
    colAction: "Що зроблено",
    colEntity: "Об'єкт",
    filterActionPlaceholder: "Дія (напр. product.update)",
    filterActionAria: "Фільтр за дією",
    filterEntityAria: "Фільтр за типом об'єкта",
    filterEntityAll: "Усі",
    systemActor: "Система",
    // The log denormalises the actor's email on purpose, so an entry stays
    // readable after the account is deleted. Show that, never a raw id.
    deletedActor: (email: string) => `${email} (акаунт видалено)`,
    noEntity: "—",
    diffCaption: "Що змінилося",
    diffFrom: "Було",
    diffTo: "Стало",

    // TASK-423 — the entity filter's options, and the panel's names for the raw
    // `entityType` values the interceptor writes (a controller's class name,
    // lowercased). The KEY is the wire value and must match the server exactly;
    // the label is what the owner reads. Ordered by the Ukrainian label so the
    // Select reads as a list rather than as an inventory of our modules.
    //
    // The filter was a free-text box until now, matched EXACTLY on the server —
    // so «Product» (as the old placeholder suggested!) matched nothing and said
    // «Немає записів», which is what an empty log says too.
    entityLabels: {
      banner: "Банери",
      blog: "Блог",
      brand: "Бренди",
      review: "Відгуки",
      productGroup: "Групи товарів",
      addonService: "Додаткові послуги",
      delivery: "Доставка",
      uploads: "Завантаження файлів",
      order: "Замовлення",
      catalogImport: "Імпорт каталогу",
      carousel: "Каруселі",
      category: "Категорії",
      siteContact: "Контакти сайту",
      user: "Користувачі",
      // TASK-441 — the media library. Deliberately its own label rather than a
      // fold into `uploads` (a file dropped straight into one content form) or
      // `productImage` (a photo bound to one product): an asset here belongs to
      // no entity and may be reused by all of them, so sharing a label would
      // make the log's entity filter answer the wrong question.
      media: "Медіатека",
      // TASK-430 — the customer-notes journal is audited like everything else
      // behind a permission, so its entries need a name here too.
      userNote: "Нотатки про клієнтів",
      payment: "Оплати",
      // TASK-476 — службові акаунти переїхали з «Користувачі» у власний розділ
      // «Персонал». Окрема мітка, а не фолд у `user`: у журналі «створено акаунт»
      // для покупця і для адміністратора — різні події, і фільтр має вміти
      // показати саме другі.
      staff: "Співробітники",
      faq: "Питання й відповіді",
      // TASK-477 — набори прав, які КОПІЮЮТЬСЯ людині при застосуванні. Окрема
      // мітка, а не фолд у `staff`: правка шаблону нікому нічого не змінює (це
      // інваріант 5), і в журналі ці два види подій мають читатися по-різному —
      // «Персонал — змінено права» стосується конкретної людини, «Шаблони прав —
      // змінено» не стосується нікого.
      permissionTemplate: "Шаблони прав",
      return: "Повернення",
      contact: "Повідомлення",
      search: "Пошуковий індекс",
      device: "Пристрої",
      discount: "Промокоди",
      page: "Сторінки",
      product: "Товари",
      productImage: "Фото товарів",
      attributeDefinition: "Характеристики",
      seoSettings: "SEO-налаштування",
      // TASK-559: PUT /admin/search/synonyms → `searchSynonyms.update`.
      searchSynonyms: "Синоніми пошуку",
      // TASK-675: /admin/notifications/telegram/* → `notification.*`.
      notification: "Сповіщення",
      // TASK-645: /admin/pickup-points/* → `pickupPoints.*`. Its own label, not a
      // fold into `delivery`: a point edit is a different event from a switch flip.
      pickupPoints: "Точки самовивозу",
      // TASK-661: /admin/home-blocks/* → `homeBlock.*` (the «Головна» screen).
      homeBlock: "Блоки головної",
      // TASK-668: /admin/preview-tokens → `previewToken.*` (signed draft previews).
      previewToken: "Прев'ю чернеток",
      // TASK-2528: PUT /admin/dashboard/launch/hidden → `launchChecklist.setHidden`.
      launchChecklist: "Запуск магазину",
    },

    // ── TASK-430: the log in Ukrainian ────────────────────────────────────────
    //
    // Until now the «Дія» column printed the raw machine key — `order.updateStatus`,
    // `seoSettings.uploadLogo` — which is the first thing an owner sees on this
    // screen and the last thing they can read.
    //
    // The label is COMPOSED from two axes rather than kept as one map of 110
    // strings, and that is the load-bearing decision here. An action is always
    // `<entityType>.<handlerName>` (AuditInterceptor builds it from the controller
    // class name and the method name), so the entity half is ALREADY named above
    // for the entity filter, and only the verb half is new. Composition means a new
    // module with familiar verbs — create / update / delete — needs exactly one new
    // entry (its entityLabels name), not one per route; a flat per-action map would
    // need six and would rot the moment somebody forgot.
    //
    // NOTHING GUARANTEES COMPLETENESS, and the UI never pretends otherwise: an
    // action whose entity or verb is missing here renders as the raw key, exactly
    // as it does today. What keeps the map from rotting is
    // `audit-action-labels.spec.ts` in store-api, which walks the real controller
    // metadata the way `permission.catalog.spec.ts` does and fails the build when an
    // audited action has no label — and when a label here matches no route any more.
    actionVerbs: {
      activate: "активовано",
      activateBrand: "активовано бренд",
      activateModel: "активовано модель",
      activateUser: "активовано акаунт",
      // TASK-2045: POST /admin/returns/:returnId/repair-steps — one step of a
      // repair (received, sent to the service centre, back, handed over), each once.
      addRepairStep: "додано етап ремонту",
      apply: "застосовано",
      approve: "схвалено",
      // TASK-1955: PUT /admin/devices/compat/bulk — одна зміна сумісності для
      // багатьох товарів (додати / прибрати / замінити). Режим і моделі — у «Змінах».
      bulkUpdateCompat: "змінено сумісність (масово)",
      // TASK-441 — фото з медіатеки, прикріплене до галереї товару. Окреме
      // слово, а не «додано»: файл не завантажували, його взяли з медіатеки, і
      // саме це має бути видно у журналі.
      attach: "прикріплено зображення",
      cancel: "скасовано",
      // TASK-396. Власник перевів вхід клієнта на нову пошту на його прохання.
      // У «Змінах» — адреса до й після та причина звернення; нова адреса ще не
      // підтверджена, лист із підтвердженням пішов на неї.
      changeEmail: "змінено email для входу",
      clearProductDelta: "скинуто винятки для товару",
      create: "створено",
      createBrand: "створено бренд",
      createCategory: "створено категорію",
      createModel: "створено модель",
      // TASK-675: POST /admin/notifications/telegram/link — одноразове посилання,
      // за яким чат підключається до сповіщень магазину.
      createTelegramLink: "створено посилання для підключення Telegram",
      // TASK-2044: POST /admin/returns/:returnId/decision — the operator's decision
      // on a return (refund / replacement / repair / reject), separate from status.
      decide: "ухвалено рішення",
      deactivate: "деактивовано",
      deactivateBrand: "деактивовано бренд",
      deactivateModel: "деактивовано модель",
      deactivateUser: "деактивовано акаунт",
      delete: "видалено",
      deleteCategory: "видалено категорію",
      deleteLogo: "видалено логотип",
      // TASK-589. The audit action set is DERIVED from the guarded mutating
      // routes, so `POST /admin/reviews/authors/:userId/hide` produces
      // `review.hideAuthor` the moment it exists — and without a verb here the
      // owner's audit log prints the raw key.
      hideAuthor: "приховано відгуки автора",
      // TASK-484. `POST /admin/orders/:orderId/access-link` derives
      // `order.issueAccessLink`. Worth its own verb rather than a generic
      // «створено»: this row is the record that somebody retired the link a
      // customer was holding, and when support asks "чому в клієнта перестало
      // відкриватись посилання", this line is the answer.
      issueAccessLink: "видано нове посилання для покупця",
      moderateMany: "промодеровано (масово)",
      publish: "опубліковано",
      // R2 (TASK-2047 / TASK-2338): the order money journal — a receipt, a
      // payout, the reversal (сторно) of an entry, the void of a LiqPay refund
      // request that never went through; `reduceCredit` lowers a return's
      // «До повернення».
      recordPayout: "записано виплату покупцеві",
      recordReceipt: "записано надходження грошей",
      reduceCredit: "зменшено суму до повернення",
      reverseEntry: "сторновано запис оплати",
      voidEntry: "анульовано запит на повернення через LiqPay",
      reindex: "перебудовано",
      reject: "відхилено",
      remove: "видалено",
      reorder: "змінено порядок",
      reorderBrands: "змінено порядок брендів",
      reorderCategories: "змінено порядок категорій",
      // TASK-587. The audit action set is DERIVED from the guarded mutating
      // routes, so `POST /admin/reviews/:id/reply` produces `review.reply` the
      // moment it exists — and without a verb here the owner's audit log prints
      // the raw key. One label, no UI: the reply screen itself is TASK-591.
      reply: "надано відповідь",
      resolve: "закрито",
      // TASK-675: DELETE /admin/notifications/telegram/bindings/:id.
      revokeTelegramBinding: "відключено Telegram-чат",
      // TASK-675: POST /admin/notifications/telegram/test.
      sendTelegramTest: "надіслано тестове повідомлення в Telegram",
      setCategoryTemplate: "налаштовано шаблон категорії",
      setColorMany: "задано колір (масово)",
      setGroupMany: "призначено групу (масово)",
      setItems: "змінено склад",
      setPassword: "скинуто пароль",
      setProductDelta: "задано винятки для товару",
      setStatus: "змінено статус",
      setStatusMany: "змінено статус (масово)",
      // TASK-478. Не «змінено власника» — передача власності магазину є єдиною
      // дією, яку не можна делегувати нікому, і в журналі вона має читатися саме
      // так, а не як ще одне редагування акаунта. Деталі — у полі «Зміни»:
      // isOwner from → to, обидві сторони на ім'я.
      transferOwnership: "передано власність магазину",
      unhideAuthor: "повернено відгуки автора",
      unpublish: "знято з публікації",
      update: "змінено",
      updateBrand: "змінено бренд",
      updateCategory: "змінено категорію",
      updateDetails: "змінено дані",
      updateDeviceCompat: "змінено сумісність",
      updateGroupDeviceCompat: "змінено сумісність групи",
      updateModel: "змінено модель",
      // TASK-477. Рядок пише не `AuditInterceptor`, а сам маршрут (див.
      // `records-own-audit.decorator.ts`) — бо цікава половина відповіді на «хто
      // тихо видав менеджеру доступ до замовлень?» це стан ДО запису, якого в
      // перехоплювача немає. Ключ дії той самий, тож мітка потрібна так само.
      updatePermissions: "змінено права",
      updateRole: "змінено роль",
      updateSettings: "змінено налаштування",
      updateSpecs: "змінено характеристики",
      updateStatus: "змінено статус",
      updateStatusMany: "змінено статус (масово)",
      upload: "завантажено файл",
      uploadBannerImage: "завантажено зображення банера",
      uploadBlogCover: "завантажено обкладинку статті",
      uploadBrandLogo: "завантажено логотип бренду",
      uploadCategoryImage: "завантажено зображення категорії",
      uploadLogo: "завантажено логотип",
      // ── відновлення товару (TASK-656) ──
      // `POST /api/products/:id/restore` derives `product.restore`: a deleted
      // product brought back, hidden.
      restore: "відновлено",
      // TASK-668: DELETE /admin/preview-tokens — «Відкликати всі прев'ю».
      revokeAll: "відкликано всі прев'ю",
      // TASK-2041: PUT /admin/seo-settings/logo — the logo chosen from the library.
      setLogoFromLibrary: "обрано логотип з медіатеки",
      returnParcelToStock: "посилку повернуто на склад",
      // TASK-2528: the «Запуск магазину» card hidden or shown on the dashboard.
      setHidden: "змінено видимість списку",
      // TASK-2050: POST /admin/orders/:orderId/parcel-refused.
      refuseParcel: "відмова / не забрав",
    },

    /** How the two halves are joined: «Замовлення — змінено статус». */
    actionLabel: (entity: string, verb: string) => `${entity} — ${verb}`,

    // ── TASK-430: «мої дії / інші співробітники» ──────────────────────────────
    //
    // Two independent axes, one query param each, because `TableFilters` owns
    // exactly one param per control — and because they answer different questions.
    //
    // «Мої дії» writes the viewer's OWN uuid into the existing `actorId` param
    // rather than a server-resolved `actor=mine`: this screen's whole point is a
    // link you can paste to a colleague (see the AuditLogView header), and a
    // `mine` that resolves per-viewer would show the recipient their own actions.
    // The uuid is ugly in the URL and exact in meaning; exact wins here.
    //
    // The role axis is the new `actorRole` filter. For this shop «інші
    // співробітники» IS «Менеджери» — the owner is the ADMIN — and unlike a
    // negated actor filter it keeps working after a manager is dismissed, because
    // the role is denormalised onto every entry.
    filterActorAria: "Фільтр за автором дії",
    filterActorAll: "Усі",
    filterActorMine: "Мої дії",
    /** An `actorId` from a pasted link that is not the viewer's own. */
    filterActorOther: (id: string) => `Співробітник ${id.slice(0, 8)}…`,
    filterRoleAria: "Фільтр за роллю",
    filterRoleAll: "Будь-який",

    // --- Доступ до розділу (TASK-639) -----------------------------------------
    // `audit:read` не видається окремою галочкою (`grantable: false`), тож
    // «попросіть власника» було б порадою в нікуди — кажемо, хто його має.
    forbidden: "У вас немає доступу до журналу дій.",
    forbiddenHint:
      "Журнал дій бачать лише власник магазину та його заступники (адміністратори). Окремо це право не видається.",

    // --- Реєстр (хвиля 198, TASK-1068, AuditLogProposal Ж1–Ж6) ----------------
    itemForms: ["запис", "записи", "записів"],
    summaryFound: "Знайдено",
    viewDefault: "Стандартний",
    sortCreatedDesc: "коли, нові зверху",
    sortCreatedAsc: "коли, старі зверху",
    sortActorAsc: "хто, А–Я",
    sortActorDesc: "хто, Я–А",
    sortActionAsc: "що зроблено, А–Я",
    sortActionDesc: "що зроблено, Я–А",
    // Групи за днями (Ж1).
    dayToday: (date: string) => `Сьогодні, ${date}`,
    dayYesterday: (date: string) => `Вчора, ${date}`,
    // Що змінилося — під реченням і в розгорнутому записі (Ж2). «Було» відоме
    // лише там, де маршрут сам пише запис (права, власність); решта записів
    // зберігає тільки тіло запиту — людське «Було» скрізь є хвостом API.
    changeTo: (field: string, to: string) => `${field} → ${to}`,
    changeFromTo: (field: string, from: string, to: string) =>
      `${field} ${from} → ${to}`,
    moreChanges: (count: number) => `ще ${count}`,
    diffField: "Поле",
    diffEmpty: "Змінених полів запис не містить.",
    valueYes: "так",
    valueNo: "ні",
    technicalDetails: "Технічні деталі",
    copyId: "Скопіювати ID",
    copiedId: "Скопійовано",
    copyIdFailed: "Не вдалося скопіювати",
    copyIdAria: (ref: string) => `Скопіювати повний ID ${ref}`,
    // «Фільтри» (Ж3). Кілька співробітників і рівень «Власник» API не вміє —
    // хвости TASK-1068; швидких видів за областю теж немає з тієї ж причини.
    filterActor: "Співробітник",
    filterActorSearch: "Знайти співробітника…",
    filterActorSearchAria: "Пошук співробітника",
    filterActorHint:
      "У списку — усі, хто колись діяв у панелі, зокрема вимкнені.",
    filterPeriod: "Період",
    periodToday: "Сьогодні",
    period7Days: "7 днів",
    period30Days: "30 днів",
    periodCustom: "Свій",
    periodSince: (date: string) => `з ${date}`,
    periodUntil: (date: string) => `до ${date}`,
    filterLevel: "Рівень",
    filterEntity: "Що змінювали",
    filtersApply: "Показати записи",
    filtersApplyCount: (countLabel: string) => `Показати ${countLabel}`,
    chipActor: (name: string) => `Співробітник: ${name}`,
    chipLevel: (level: string) => `Рівень: ${level}`,
    chipEntity: (label: string) => `Що змінювали: ${label}`,
    chipPeriod: (range: string) => `Період: ${range}`,
    chipAction: (label: string) => `Дія: ${label}`,
    // Об'єкт запису в реченні: «Змінено статус замовлення #10045». Назви
    // об'єкта в записі немає (хвіст API), тож іменник + короткий номер.
    entityNouns: {
      addonService: "послуга",
      attributeDefinition: "характеристика",
      banner: "банер",
      blog: "стаття",
      brand: "бренд",
      carousel: "карусель",
      catalogImport: "імпорт каталогу",
      category: "категорія",
      contact: "повідомлення",
      delivery: "доставка",
      device: "пристрій",
      discount: "промокод",
      faq: "питання",
      media: "файл медіатеки",
      order: "замовлення",
      page: "сторінка",
      payment: "оплата замовлення",
      permissionTemplate: "шаблон прав",
      product: "товар",
      productGroup: "група товарів",
      productImage: "фото товару",
      return: "повернення",
      review: "відгук",
      search: "пошуковий індекс",
      searchSynonyms: "синоніми пошуку",
      seoSettings: "SEO-налаштування",
      siteContact: "контакти сайту",
      staff: "співробітник",
      uploads: "файл",
      user: "клієнт",
      userNote: "нотатка про клієнта",
      // TASK-2534: record types the API names (`AuditRefType`) where they
      // differ from the entry's own entity type.
      blogCategory: "категорія блогу",
      blogPost: "стаття",
      deviceModel: "модель пристрою",
      deviceBrand: "бренд пристроїв",
      pickupPoint: "точка самовивозу",
      pickupPoints: "точка самовивозу",
    },
    // «Поле» людськими словами (Ж2). Ключ — поле тіла запиту; a field without
    // a label goes to «Технічні деталі» (TASK-2534).
    fieldLabels: {
      attributes: "Характеристики",
      brandId: "Бренд",
      categoryId: "Категорія",
      code: "Код",
      compareAtPrice: "Стара (закреслена) ціна",
      description: "Опис",
      email: "Email",
      expiresAt: "Діє до",
      firstName: "Ім'я",
      groupId: "Група",
      image: "Зображення",
      internalNotes: "Внутрішні нотатки",
      isActive: "Показується",
      isOwner: "Власник",
      keywords: "Ключові слова",
      lastName: "Прізвище",
      maxRedemptions: "Ліміт використань",
      metaDescription: "SEO-опис",
      metaTitle: "SEO-заголовок",
      minSpend: "Мінімальна сума",
      name: "Назва",
      operatorNotes: "Примітки",
      outcome: "Результат",
      parentId: "Батьківська категорія",
      paymentStatus: "Статус оплати",
      permissions: "Права",
      phone: "Телефон",
      positionOrder: "Порядок",
      price: "Ціна",
      reason: "Причина",
      refundedAmount: "Сума повернення",
      restock: "Повернути на склад",
      role: "Роль",
      shippingAddress: "Адреса доставки",
      skipped: "Не показано: не готові до публікації",
      sku: "Артикул",
      slug: "Адреса (slug)",
      startsAt: "Діє з",
      status: "Статус",
      stock: "Залишок",
      title: "Заголовок",
      trackingNumber: "ТТН",
      type: "Тип",
      value: "Значення",
      // TASK-2534: fields that used to show as a raw key. A field without a
      // label here goes to «Технічні деталі», never into the table.
      amountKop: "Сума",
      kind: "Вид",
      mode: "Режим",
      note: "Примітка",
      occurredAt: "Коли",
      ogImage: "Зображення для соцмереж",
      specs: "Характеристики",
      deviceModelIds: "Моделі пристроїв",
      deviceBrandId: "Бренд пристроїв",
      productIds: "Товари",
      productId: "Товар",
      items: "Позиції",
      addonServiceIds: "Послуги",
      carouselId: "Карусель",
      pickupPointId: "Точка самовивозу",
      userId: "Клієнт",
      targetUserId: "Співробітник",
      copyOfOrderId: "Копія замовлення",
      returnId: "Повернення",
      moveToId: "Товари перенесено до",
      color: "Колір",
      publishedAt: "Опубліковано",
    },
    // --- Records by name (TASK-2534) -------------------------------------------
    // A record that is gone: hard-deleted has no name left, soft-deleted keeps
    // it — neither is linked.
    refDeleted: "видалено",
    refDeletedName: (name: string) => `${name} (видалено)`,
    /** An object or a list of objects in the table; the raw shape is in details. */
    changedCount: (count: number) => `змінено (${count})`,
    /** A list the log kept as a count only (`[N items]`). */
    listItemForms: ["позиція", "позиції", "позицій"],
    // A bulk action without a single object: «Призначено групу (масово) ·
    // 3 товари». Keyed by the first half of the action.
    countForms: {
      product: ["товар", "товари", "товарів"],
      category: ["категорія", "категорії", "категорій"],
    },
    technicalFieldsCaption: "Службові поля запису",
  },

  // --- Own admin profile (TASK-317) -------------------------------------------
  profile: {
    metaTitle: "Мій профіль — Адмін",
    heading: "Мій профіль",
    accountSection: "Акаунт",
    fieldEmail: "Електронна пошта",
    // Wave 198: the access LEVEL (owner / admin / manager), as on «Персонал».
    fieldRole: "Рівень",
    fieldUserId: "ID",
    permissionsSection: "Ваші права",
    permissionsOwner:
      "Ви власник магазину: усі права, зокрема керування персоналом і журнал дій.",
    permissionsEmpty:
      "Вам поки не видано жодного права. Зверніться до власника магазину.",
    permissionsLoading: "Завантаження прав…",
    passwordSection: "Зміна пароля",
    passwordDescription:
      "Після зміни пароля всі інші ваші сесії буде завершено.",
    currentPassword: "Поточний пароль",
    newPassword: "Новий пароль",
    confirmPassword: "Повторіть новий пароль",
    passwordSubmit: "Змінити пароль",
    passwordToastDone: "Пароль змінено",
    passwordToastFailed: "Не вдалося змінити пароль",
    passwordWrongCurrent: "Поточний пароль вказано невірно.",
    passwordMismatch: "Паролі не збігаються",
    passwordWeak:
      "Пароль має містити щонайменше 8 символів, велику й малу літери та цифру",
    passwordRequired: "Вкажіть пароль",
    // Wave 198 (TASK-1055, ProfileProposal П1–П4).
    fieldName: "Ім'я",
    // The owner's level here is the shop's owner, not «Адміністратор» (which
    // the old role line said, out of step with the header's «Власник»).
    levelOwner: "Власник магазину",
    copyId: "Скопіювати",
    copyIdDone: "Скопійовано",
    copyIdFailed: "Не вдалося скопіювати — виділіть ID вручну",
    copyIdAria: "Скопіювати ID",
    permissionsOtherZone: "Інше",
    permissionsMoreHint:
      "Потрібно більше? Попросіть власника додати право в розділі «Співробітники» — на вашій картці.",
  },

  // --- Newsletter subscribers (TASK-188) --------------------------------------
  subscribers: {
    metaTitle: "Підписники — Адмін",
    heading: "Підписники розсилки",
    // `GET /api/newsletter/admin` шукає лише за email — ім'я клієнта й
    // пристрій з артборда ПД1 є хвостом API, тож плейсхолдер їх не обіцяє.
    searchPlaceholder: "Пошук за email…",
    searchAria: "Пошук підписників",
    filterStatusAria: "Фільтр за статусом",
    statusSubscribed: "Підписаний",
    statusUnsubscribed: "Відписався",
    loadError: "Не вдалося завантажити підписників. Спробуйте ще раз.",
    colEmail: "Email",
    colStatus: "Статус",
    colSource: "Джерело",
    colDate: "Підписався",
    sourceEmpty: "—",
    exportError: "Не вдалося експортувати CSV. Спробуйте ще раз.",

    // --- Wave 198, SubscribersProposal ПД1–ПД9 (TASK-1063) --------------------
    // «…і хто чекає на товар» з артборда — лише з вкладкою «Чекають на товар»
    // (TASK-1066); до того підпис каже те, що на екрані є.
    intro: "Хто погодився отримувати листи магазину.",
    viewSubscribed: "Підписані",
    viewUnsubscribed: "Відписані",
    viewAll: "Усі",
    itemForms: ["підписник", "підписники", "підписників"],
    summaryFound: "Знайдено",
    summaryBreakdown: (subscribed: number, unsubscribed: number) =>
      `підписаних ${subscribed}, відписались ${unsubscribed}`,
    sortCreatedDesc: "підписався, нові зверху",
    sortCreatedAsc: "підписався, старі зверху",
    sortEmailAsc: "email, А→Я",
    sortEmailDesc: "email, Я→А",
    sortStatusAsc: "статус, спершу підписані",
    sortStatusDesc: "статус, спершу відписані",
    viewDefault: "Стандартний",
    filterStatus: "Статус",
    filtersApply: "Показати підписників",
    chipStatus: (label: string) => `Статус: ${label}`,
    chipSearch: (query: string) => `Пошук: «${query}»`,
    colUnsubscribed: "Відписався",
    // Ключі `source` з вітрини (`NewsletterSubscribeForm source=…`) людською
    // мовою; невідомий ключ показуємо як є, а не ховаємо.
    sourceHome: "Головна",
    sourcePromo: "Сторінка акції",
    sourceBlog: "Блог",
    sourceFooter: "Футер сайту",
    emptyAllTitle: "Підписників ще немає",
    emptyAllBody:
      "Вони з'являться, коли відвідувачі підпишуться на розсилку — на головній сторінці, на сторінці акції або в блозі.",
    emptySearchTitle: (query: string) => `Нікого за запитом «${query}»`,
    emptySearchBody: (query: string) =>
      `Немає адрес із «${query}». Перевірте написання або скиньте пошук.`,
    emptySearchReset: "Скинути пошук",
    emptyStatusTitle: (label: string) =>
      `Немає підписників зі статусом «${label}»`,
    emptyStatusBody: "Спробуйте інший вид або скиньте фільтр.",
    emptyReset: "Скинути фільтри",
    exportFootnote: "Разом із датою й джерелом згоди — на випадок перевірки.",
    rowOpen: "Картка підписника",
    cardSince: (date: string) => `з ${date}`,
    cardSection: "Підписка",
    cardUpdated: "Остання зміна",
  },

  userBan: {
    toastDeactivated: "Акаунт клієнта деактивовано.",
    toastActivated: "Акаунт клієнта активовано.",
    toastFailed: "Не вдалося оновити статус клієнта.",
    cannotSelf: "Неможливо деактивувати власний акаунт.",
    deactivateUserAria: "Деактивувати клієнта",
    activateUserAria: "Активувати клієнта",
    // Wave 198, UsersProposal К6 — деактивація лише через AlertDialog.
    deactivateOpen: "Деактивувати…",
    confirmTitle: "Деактивувати акаунт клієнта?",
    confirmDescription: (who: string) =>
      `${who} більше не зможе увійти в кабінет на сайті. Його замовлення, відгуки й нотатки лишаться. Повернути доступ можна будь-коли кнопкою «Активувати».`,
    confirmAction: "Деактивувати",
  },

  statusToggle: {
    productDeactivate: "Приховати",
    productActivate: "Показати",
    categoryDeactivate: "Приховати категорію",
    categoryActivate: "Показувати категорію на сайті",
  },

  // --- Product groups (TASK-115 / TASK-142) -----------------------------------
  productGroups: {
    metaTitle: "Групи товарів — Адмін",
    metaTitleNew: "Створення групи — Адмін",
    metaTitleEdit: "Редагування групи — Адмін",
    heading: "Групи товарів",
    add: "Додати групу",
    loadError: "Не вдалося завантажити групи товарів. Спробуйте ще раз.",
    empty: "Груп товарів ще немає. Створіть свою першу групу.",
    searchPlaceholder: "Пошук за назвою групи…",
    searchAria: "Пошук груп товарів",
    colName: "Група",
    colAxes: "Вибір на сайті",
    colPositions: "Позицій",
    colStatus: "Статус",
    back: "← Групи товарів",
    createHeading: "Нова група",
    editHeading: "Редагування групи",
    createSubmit: "Створити групу",
    loadOneError: "Не вдалося завантажити групу. Спробуйте ще раз.",
    positionsHeading: "Позиції",
    positionsEmpty:
      "Позицій ще немає. Натисніть «Додати позицію…» або оберіть цю групу в полі «Група» у формі товару.",
    toastCreated: "Групу створено",
    toastCreateFailed: "Не вдалося створити групу",
    toastUpdated: "Групу оновлено",
    toastUpdateFailed: "Не вдалося оновити групу",

    // Wave 198 (ProductGroupsProposal ГТ1–ГТ10, TASK-1084). The status words are
    // NOT the canon «Показується / Приховано»: the group flag does not reach the
    // storefront yet (TASK-1031), and a badge must not promise what the site
    // does not do.
    intro:
      "Група збирає варіанти одного товару — пам'ять, колір, довжину — в одну картку на сайті: " +
      "покупець обирає значення, а сайт відкриває потрібну позицію.",
    viewOnly:
      "Ви можете переглядати групи, але не змінювати. «Додати групу» і дії рядка сховано, бо немає права «Товари: змінювати».",
    statusActive: "Активна",
    statusInactive: "Неактивна",
    summaryFound: "Знайдено",
    itemForms: ["група", "групи", "груп"],
    noPositions: "позицій немає",
    positionsCount: (n: number) =>
      countLabel(n, ["позиція", "позиції", "позицій"]),
    positionsEmptyNew:
      "Позицій ще немає. Збережіть групу — тоді зможете додати позиції.",
    positionsHint:
      "Клік по рядку відкриває товар. Значення вибору — це характеристики позиції: змінюються у формі товару. У «⋯» рядка — «Прибрати з групи».",
    colPrice: "Ціна",
    colStock: "Наявність",
    stockUnits: (n: number) => `${n} шт.`,
    missingValue: "— немає",
    missingValueAria: (axis: string) => `Немає значення «${axis}»`,
    duplicateAria: "Така сама пара значень, як в іншої позиції",
    positionShown: "Показується",
    positionHidden: "Приховано",
    positionOutOfStock: "Немає в наявності",
    openProduct: "Відкрити товар",
    openProductAria: (name: string) => `Відкрити товар «${name}»`,
    removeFromGroup: "Прибрати з групи…",
    removeConfirmTitle: (name: string) => `Прибрати «${name}» з групи?`,
    removeConfirmBody:
      "Товар лишиться в каталозі, але зникне з вибору варіантів на сторінках інших позицій групи. Повернути можна через «Додати позицію…».",
    removeConfirmAction: "Прибрати",
    toastRemoved: "Позицію прибрано з групи",
    toastRemoveFailed: "Не вдалося прибрати позицію з групи",
    addPositions: "Додати позицію…",
    problemsLead: (n: number) =>
      `${countLabel(n, ["проблема", "проблеми", "проблем"])} в позиціях`,
    problemsBody:
      " — покупець не зможе обрати частину варіантів. Виправте їх у формі товару.",
    preview: "Як виглядає на сайті",
    previewEmpty:
      "Додайте вибір і позиції — тут з'явиться те, що бачить покупець.",
    openOnSite: "Відкрити на сайті",
    summaryShown: "Показується",
    summaryShownValue: (shown: number, total: number) =>
      `${shown} з ${countLabel(total, ["позиції", "позицій", "позицій"])}`,
    summaryPrices: "Ціни",
    pickerTitle: "Додати позиції в групу",
    pickerHint: "Товар може бути лише в одній групі.",
    pickerSearch: "Назва товару…",
    pickerSearchAria: "Пошук товарів",
    pickerPrompt: "Почніть вводити назву товару.",
    pickerEmpty: "Нічого не знайдено.",
    pickerInOther: (group: string) =>
      `Уже в групі «${group}» — спершу приберіть звідти`,
    pickerInOtherUnnamed: "Уже в іншій групі — спершу приберіть звідти",
    pickerInThis: "Уже в цій групі",
    pickerSelected: (n: number) => `Обрано: ${n}`,
    pickerSubmit: (n: number) =>
      `Додати ${countLabel(n, ["позицію", "позиції", "позицій"])}`,
    toastAdded: (n: number) =>
      `Додано в групу: ${countLabel(n, ["позиція", "позиції", "позицій"])}`,
    toastAddFailed: "Не вдалося додати позиції в групу",
  },

  productGroupForm: {
    name: "Назва групи",
    axes: "Вибір на сайті",
    axesHint:
      "Що покупець обирає на сторінці товару. Назва має збігатися з характеристикою, записаною в позиціях, — список підказує ті, що в них уже є.",
    axisPlaceholder: "Характеристика…",
    axisNameAria: (i: number) => `Вибір ${i}: характеристика`,
    removeAxisAria: (i: number) => `Прибрати вибір ${i}`,
    addAxis: "Додати вибір",
    active: "Активна група",
    submit: "Зберегти",
    errors: {
      nameRequired: "Вкажіть назву групи.",
      nameMax: "Назва має містити не більше 255 символів",
      // TASK-1984: ProductGroupAxisInputDto.name @MaxLength(50).
      axisMax: "Назва характеристики — не довше 50 символів",
    },

    // Wave 198 (ProductGroupsProposal ГТ3–ГТ6, TASK-1084).
    sectionMain: "Основне",
    namePlaceholder: "Напр.: Смартфон Apple iPhone 16 Pro",
    nameHint: "Бачите лише ви — на сайті кожна позиція має свою назву.",
    axesOrder: "Порядок = порядок на сайті",
    axisUsage: (n: number) =>
      `у ${countLabel(n, ["позиції", "позиціях", "позиціях"])}`,
    axesNoPositions:
      "Позицій ще немає — впишіть назву так, як її записано в характеристиках товарів.",
    moveAxisAria: (name: string) =>
      `Перемістити «${name}»: стрілки вгору або вниз`,
    axisMoved: (name: string, position: number, total: number) =>
      `«${name}»: позиція ${position} з ${total}`,
    unnamedAxis: "без назви",
    // Honest until TASK-1031 makes the flag a visibility condition.
    activeHint:
      "Поки що це позначка лише для адмінки: позиції групи показуються на сайті незалежно від неї. Щоб сховати один варіант, приховайте саму позицію.",
    formAlert: "Не вдалося зберегти — виправте поля нижче.",
  },

  productImages: {
    upload: "Завантажити зображення",
    hint: "JPEG, PNG, WebP або GIF — до 20 МБ кожен; великі зменшимо самі.",
    loadError: "Не вдалося завантажити зображення. Спробуйте ще раз.",
    empty:
      "Зображень ще немає. Завантажте перше, щоб задати обкладинку товару.",
    primary: "Обкладинка",
    alt: "Зображення товару",
    moveLeft: "Перемістити ліворуч",
    moveRight: "Перемістити праворуч",
    setPrimary: "Зробити обкладинкою",
    deleteImage: "Видалити зображення",
    deleteTitle: "Видалити зображення?",
    deleteDescription:
      "Це назавжди видалить зображення з товару та сховища. Дію не можна скасувати.",
    toastUploaded: "Зображення завантажено",
    toastUploadFailed: "Помилка завантаження — перевірте тип і розмір файлу",
    toastReorderFailed: "Не вдалося змінити порядок зображень",
    toastDeleted: "Зображення видалено",
    toastDeleteFailed: "Не вдалося видалити зображення",
    // TASK-424 — drag-and-drop a batch. Each photo is its own request, so one
    // rejected file no longer takes the whole batch down with it; the queue below
    // reports each file separately and offers a retry per file.
    dropZone: "Перетягніть фото сюди",
    dropZoneOr: "або",
    dropZoneActive: "Відпустіть, щоб завантажити",
    dropZoneAria:
      "Зона для перетягування зображень товару. Або скористайтеся кнопкою «Завантажити зображення».",
    queueHeading: "Завантаження",
    queueProgress: (done: number, total: number) => `готово ${done} з ${total}`,
    statusQueued: "У черзі",
    statusUploading: "Завантаження…",
    statusDone: "Готово",
    statusFailed: "Не вдалося",
    retry: "Повторити",
    retryAll: "Повторити невдалі",
    clearQueue: "Очистити список",
    errorTooLarge: "Файл завеликий — максимум 20 МБ.",
    errorUnsupportedType: "Не зображення або непідтримуваний формат.",
    errorGeneric: "Не вдалося завантажити. Спробуйте ще раз.",
    announceUploaded: (name: string) => `${name} — завантажено`,
    announceFailed: (name: string, reason: string) => `${name} — ${reason}`,
    announceAllDone: (done: number, failed: number) =>
      failed === 0
        ? `Завантаження завершено: ${done}`
        : `Завантаження завершено: ${done}, не вдалося ${failed}`,
    // TASK-442 — фото, підібрані ще до створення товару. Завантажити їх нікуди
    // (ендпоінт має `:id`), тож вони чекають у списку до натискання «Створити
    // товар»; перше в списку стане головним.
    stagedHint:
      "Фото завантажаться одразу після створення товару. Перше в списку стане головним.",
    stagedEmpty: "Фото ще не додано.",
    stagedCount: (count: number) => `Готово до завантаження: ${count}`,
    removeStaged: (name: string) => `Прибрати «${name}» зі списку`,
    // Хвиля 198 (TASK-1050, TASK-1104): обкладинка — це перше фото.
    coverHint: "Порядок — стрілками. Перше фото — обкладинка.",
  },

  // Media library («Медіатека», TASK-441, план 177) — окремий екран `/media`:
  // сітка всіх завантажених зображень, пачкове завантаження, пошук за описом і
  // тегом, редагування опису/тегів і видалення з перевіркою використання.
  //
  // Помилки завантаження (errorTooLarge / errorUnsupportedType / errorGeneric)
  // навмисно повторюють формулювання з `productImages`: це той самий
  // `imageUploadErrorMessage` і той самий контракт статусів API, тож одна й та
  // сама відмова не повинна звучати по-різному на двох екранах.
  mediaLibrary: {
    metaTitle: "Медіатека — Адмін",
    heading: "Медіатека",
    subheading:
      "Усі завантажені зображення в одному місці. Опис і теги допомагають знайти потрібне, а видалити можна лише те, що ніде не використовується.",
    searchPlaceholder: "Опис, тег або назва файлу…",
    searchAria: "Пошук у медіатеці",
    loadError: "Не вдалося завантажити медіатеку. Спробуйте ще раз.",
    empty:
      "У медіатеці ще немає зображень. Завантажте перше — і його можна буде використати будь-де.",
    readOnlyHint:
      "У вас доступ лише до перегляду медіатеки. Щоб завантажувати або видаляти зображення, попросіть власника надати право «Завантажувати та видаляти медіа».",

    // ── Пачкове завантаження ────────────────────────────────────────────────
    upload: "Завантажити файли",
    dropZone: "Перетягніть зображення сюди",
    dropZoneOr: "або",
    dropZoneActive: "Відпустіть, щоб завантажити",
    dropZoneAria:
      "Зона для перетягування зображень. Або скористайтеся кнопкою «Завантажити файли».",
    hint: "JPEG, PNG, WebP або GIF — до 20 МБ кожен; великі зменшимо самі.",
    queueHeading: "Завантаження",
    queueProgress: (done: number, total: number) => `Готово ${done} з ${total}`,
    statusQueued: "У черзі",
    statusUploading: "Завантаження…",
    statusDone: "Готово",
    statusFailed: "Не вдалося",
    retry: "Повторити",
    retryAll: "Повторити невдалі",
    clearQueue: "Очистити список",
    errorTooLarge: "Файл завеликий — максимум 20 МБ.",
    errorUnsupportedType: "Не зображення або непідтримуваний формат.",
    errorGeneric: "Не вдалося завантажити. Спробуйте ще раз.",
    toastUploaded: "Зображення завантажено",
    toastUploadFailed: "Помилка завантаження — перевірте тип і розмір файлу",
    announceUploaded: (name: string) => `${name} — завантажено`,
    announceFailed: (name: string, reason: string) => `${name} — ${reason}`,
    announceAllDone: (done: number, failed: number) =>
      failed === 0
        ? `Завантаження завершено: ${done}`
        : `Завантаження завершено: ${done}, не вдалося ${failed}`,

    // ── Картка в сітці ──────────────────────────────────────────────────────
    openCardAria: (name: string) => `Відкрити зображення «${name}»`,
    noAlt: "Без опису",
    usedInBadge: (count: number) =>
      `У ${count} ${pluralUk(count, ["місці", "місцях", "місцях"])}`,
    unusedBadge: "Не використовується",
    thumbAlt: "Зображення з медіатеки",

    // ── Картка деталей ──────────────────────────────────────────────────────
    detailTitle: "Зображення",
    detailLoadError: "Не вдалося завантажити дані зображення.",
    close: "Закрити",
    altLabel: "Опис (alt)",
    altPlaceholder: "Напр.: Чохол MagSafe для iPhone 16 Pro, чорний",
    altHint:
      "Що зображено. Його читають незрячі користувачі й пошукові системи. Порожнє поле означає «зображення декоративне». Зберігається само, щойно ви вийдете з поля.",
    tagsLabel: "Теги",
    tagsPlaceholder: "Додати тег…",
    tagsHint: "Enter або кома — новий тег. До 20 тегів, за ними працює пошук.",
    tagsInvalid:
      "Забагато тегів або задовгий тег: максимум 20 тегів, кожен до 50 символів.",
    saving: "Збереження…",
    saved: "Збережено",
    saveError: "Не вдалося зберегти. Спробуйте ще раз.",
    dimensions: (width: number, height: number) => `${width} × ${height} px`,
    unknownValue: "невідомо",
    openOriginal: "Відкрити оригінал",
    uploadedAt: "Завантажено",

    // ── Використання та видалення ───────────────────────────────────────────
    usageHeading: "Де використовується",
    usageEmpty: "Ніде не використовується — можна видалити.",
    usageRow: (kind: string, label: string) => `${kind} — «${label}»`,
    delete: "Видалити",
    deleteConfirmQuestion: "Видалити це зображення назавжди?",
    deleteConfirm: "Так, видалити",
    deleteBlocked: (count: number) =>
      count === 1
        ? "Видалити можна лише невикористане — спершу замініть його в цьому місці."
        : `Видалити можна лише невикористане — спершу замініть його в цих ${count} ${pluralUk(count, ["місці", "місцях", "місцях"])}.`,
    // 409: використання зʼявилося вже після того, як ми показали картку.
    conflictHeading: "Зображення досі використовується — видалити не можна",
    conflictHint:
      "Ось де воно стоїть просто зараз. Приберіть або замініть його там, а потім поверніться сюди.",
    toastDeleted: "Зображення видалено",
    toastDeleteFailed: "Не вдалося видалити зображення",

    // Наші українські назви для `MediaUsageEntity.kind` — API навмисно не
    // віддає жодного тексту для операторки, лише назву колонки.
    usageKinds: {
      PRODUCT_IMAGE: "Фото товару",
      PRODUCT_DESCRIPTION: "Опис товару",
      PRODUCT_OG_IMAGE: "Соцкартка товару",
      CATEGORY_IMAGE: "Зображення категорії",
      CATEGORY_OG_IMAGE: "Соцкартка категорії",
      BRAND_LOGO: "Логотип бренду",
      BANNER_IMAGE: "Банер",
      BLOG_COVER_IMAGE: "Обкладинка статті",
      BLOG_OG_IMAGE: "Соцкартка статті",
      BLOG_CONTENT: "Текст статті",
      PAGE_CONTENT: "Текст сторінки",
      PAGE_OG_IMAGE: "Соцкартка сторінки",
      SEO_DEFAULT_OG_IMAGE: "Соцкартка сайту",
      SEO_STORE_LOGO: "Логотип магазину",
    },

    // ── Хвиля 198, МТ1–МТ12 (TASK-1077) ─────────────────────────────────────
    // Картка з трьох рядків: опис, звідки файл, розміри · вага · дата.
    noAltAdd: "Без опису — додайте",
    // Ассети, створені бекфілом із фото товарів (TASK-441): розмірів і автора
    // в них немає — тож чесно кажемо, звідки вони, а не «невідомо · невідомо».
    importedSource: "з каталогу (імпорт)",
    cardDimensions: (width: number, height: number) => `${width} × ${height}`,
    newBadge: "Нове",
    dropStrip:
      "Перетягніть зображення будь-куди на цю сторінку або натисніть «Завантажити файли».",
    dropOverlayHint: "JPEG, PNG, WebP або GIF — до 20 МБ кожен",
    dropOverlayCount: (count: number) =>
      countLabel(count, ["файл", "файли", "файлів"]),
    pendingQueued: "у черзі",
    pendingUploading: (percent: number | null) =>
      percent === null ? "завантажується…" : `завантажується… ${percent}%`,
    // Діалог: дані файлу ліворуч.
    fileLabel: "Файл",
    dimensionsLabel: "Розміри",
    formatLabel: "Формат",
    notMeasured: "не виміряно під час імпорту",
    copyLink: "Копіювати посилання",
    copyLinkDone: "Посилання скопійовано",
    copyLinkFailed: "Не вдалося скопіювати — виділіть посилання вручну",
    usageOpen: "Відкрити →",
    usageOpenAria: (kind: string, label: string) =>
      `Відкрити: ${kind} «${label}»`,
    tagRemoveAria: (tag: string) => `Прибрати тег «${tag}»`,
    gridAria: "Зображення медіатеки",

    // ── Добірки й сортування (TASK-1730) ────────────────────────────────────
    viewsAria: "Добірка зображень",
    viewAll: "Усі",
    viewUnused: "Не використовуються",
    viewNoAlt: "Без опису",
    sortAria: "Сортування",
    sortNewest: "Спершу нові",
    sortOldest: "Спершу старі",
    sortLargest: "Спершу великі",
    emptyUnused: "Невикористаних зображень немає — кожне десь стоїть.",
    emptyNoAlt: "Усі зображення вже мають опис.",

    // ── Оригінальна назва файлу (TASK-1731) ─────────────────────────────────
    // «WebP · зменшено з JPEG» — формат, у якому файл прийшов, коли конвеєр
    // перекодував його у WebP.
    convertedFrom: (format: string) => `зменшено з ${format}`,
  },

  // Пікер медіатеки (TASK-441, крок e) — одна кнопка в кожній формі, два шляхи:
  // взяти наявне зображення або завантажити нове (яке одразу стає ассетом
  // медіатеки, а не разовим файлом у полі).
  mediaPicker: {
    trigger: "З медіатеки",
    title: "Медіатека",
    description:
      "Оберіть наявне зображення або завантажте нове — воно одразу потрапить до медіатеки й буде доступне в інших формах.",
    tabBrowse: "Обрати наявне",
    tabUpload: "Завантажити нове",
    // Та сама плитка, що й на екрані «/media», але робить вона інше — і
    // доступна назва це єдине місце, де незряча операторка про це дізнається.
    pickCardAria: (name: string) => `Обрати зображення «${name}»`,
    searchLabel: "Пошук у медіатеці",
    // Пікер має власну пагінацію, а не спільну TablePagination: та пише
    // `?page=` в адресу, а діалог висить над формою, чию адресу чіпати не можна.
    prevPage: "Попередня сторінка",
    nextPage: "Наступна сторінка",
    // Фото товару — єдина точка, де обране зображення не рядок-URL, а рядок у
    // галереї, тож тут є свій запит і свої повідомлення.
    toastAttached: "Зображення додано до галереї",
    toastAttachFailed: "Не вдалося додати зображення до галереї",
    announceAttached: (name: string) => `${name} — додано до галереї`,
    // Кнопка «Зображення ▾» у тулбарі редактора (з хвилі 198 — меню).
    editorInsert: "Зображення",
    // Створення товару: галерея ще не існує (немає id), тож прикріпляти нема до
    // чого. Чесніше сказати це, ніж показати кнопку, що поверне 404.
    galleryNeedsProduct:
      "Медіатека стане доступною після збереження — зараз галереї ще не існує.",
    // Хвиля 198, БЛ11: плитка лише ВИБИРАЄ (підсвітка), а підтверджує вибір
    // окрема кнопка — рішення власника.
    useSelected: "Використати вибране",
    // TASK-2477: an image field for an operator with neither media key — no
    // upload, no picker, no link box left; the current image stays visible.
    fieldNoAccess:
      "Змінити зображення можна лише з доступом до розділу «Медіатека» — попросіть адміністратора.",
    // TASK-2477: media:read without media:write — pick or remove, no upload.
    fieldPickOnly:
      "Виберіть зображення з медіатеки. Завантажити новий файл може той, хто має право змінювати медіатеку.",
  },

  // Content map («Де що на сайті», TASK-264) — an orientation page that maps each
  // storefront region to the admin section that edits it, with a live active
  // count + shown/hidden marker. Copy is written at the category level ("N
  // active items exist here"), reusing the FAQ "Показується"/"Приховано" wording.
  contentMap: {
    // TASK-720: the heading repeats the sidebar item (nav.contentMap) — the page
    // used to be called «Карта контенту» under a menu item with another name.
    metaTitle: "Де що на сайті — Адмін",
    heading: "Де що на сайті",
    subheading:
      "Оберіть сторінку сайту — побачите, з яких блоків вона складається, що в кожному зараз і де це редагувати.",
    loadError: "Не вдалося порахувати",
    loading: "Рахуємо…",
    // The static, non-clickable note covering catalog/PDP product content.
    catalogNote:
      "Назви, ціни, фото й характеристики товарів — у розділах «Товари» та «Категорії». Кошик і оформлення замовлення не редагуються.",
    // TASK-720: banner zones use the placement names of the Banners screen
    // (banners.placements / bannerForm.placements) — one slot, one name.
    // Wave 198 (ContentMapProposal): `source` is the zone's title on its card,
    // `appliesTo` the line under it saying where on the page it sits.
    zones: {
      announcementBar: {
        source: "Смуга оголошень",
        target: "Банери",
        appliesTo: "Тонка смуга над шапкою — і тут, і на всіх сторінках",
      },
      heroSlide: {
        source: "Головний слайдер",
        target: "Банери",
        appliesTo: "Перший екран головної",
      },
      promoTile: {
        source: "Промо-плитки",
        target: "Банери",
        appliesTo: "Три плитки під слайдером",
      },
      promoBanner: {
        source: "Промо-банер",
        target: "Банери",
        appliesTo: "Широка смуга посередині",
      },
      faq: {
        source: "FAQ-блок",
        target: "FAQ",
        appliesTo: "Сторінка «Інформація» та кожна картка товару",
      },
      legalPages: {
        source: "Правові документи",
        target: "Сторінки → Юридичні",
        appliesTo: "Розділ «Правова інформація» та кожен документ",
      },
      // TASK-435 — the Pages screen edits three different things, so the map
      // shows three entries rather than one that quietly covered all of them.
      infoPages: {
        source: "Довідкові сторінки (зокрема «Про нас»)",
        target: "Сторінки → Довідкові",
        appliesTo:
          "Розділ «Інформація та підтримка»: блок «Про нас» і кожна довідкова сторінка",
      },
      hubPages: {
        source: "Заголовки й описи розділів для Google",
        target: "Сторінки → Хаби",
        appliesTo:
          "Категорії, Каталог, Блог, Правова інформація, Контакти, Інформація, Акції — невидимо на сторінці",
      },
      blog: {
        source: "Стрічка блогу",
        target: "Блог",
        appliesTo: "Сторінка «Блог»",
      },
      siteContact: {
        // TASK-721: what the Contacts form edits is listed in the zone's state
        // (`contactParts`) — there is no address field (TASK-873).
        source: "Контакти",
        target: "Контакти",
        appliesTo: "Футер кожної сторінки й сторінка «Контакти»",
      },
      seoSettings: {
        // TASK-433 put the store name behind this same screen, and "where do I
        // change the name?" is exactly the question this map exists to answer.
        source: "Назва магазину і SEO за замовчуванням",
        target: "SEO",
        appliesTo:
          "Вкладка браузера, прев'ю посилань, Google — невидимо на сторінці",
      },
      // AD-CNT-26 (TASK-429): /promo існує в шапці магазину, але його не було на
      // цій карті — і з адмінки не було видно, що ним керує розділ «Промокоди».
      promoCodes: {
        source: "Промокоди тижня",
        target: "Промокоди",
        appliesTo: "Сторінка «Акції» (/promo)",
      },
      // Wave 198 — the carousels are zones of the home page. Since plan 186
      // (TASK-664) where they stand is set on «Головна» (/home), not on the
      // carousel, so both zones link there.
      carouselTabs: {
        source: "Вкладки з товарами",
        target: "Головна",
        appliesTo: "Блоки з вкладками — «Популярне» та інші",
      },
      carouselRails: {
        source: "Рядки товарів",
        target: "Головна",
        appliesTo: "Окремі рядки — кожна карусель своїм блоком",
      },
      saleProducts: {
        source: "Товари зі знижкою",
        target: "Товари",
        appliesTo: "Сітка під промокодами",
      },
      // Plan 186 (TASK-664): the homepage itself — which sections it has and in
      // what order — is the «Головна» screen.
      homeBlocks: {
        source: "Блоки головної",
        target: "Головна",
        appliesTo:
          "Які секції є на головній і в якому порядку — слайдер, вкладки, рядки товарів, підписка",
      },
      // TASK-2698: the subscribe form. One switch — the block «Підписка на
      // розсилку» on «Головна» — shows or hides it on the homepage and on /promo.
      newsletter: {
        source: "Підписка на розсилку",
        target: "Головна",
        appliesTo:
          "Форма підписки внизу головної; той самий перемикач ховає її й на «Акціях»",
      },
    },

    // Wave 198 (ContentMapProposal ДЩ1–ДЩ4, TASK-1076): tabs by storefront
    // page, a numbered page schema, zone cards with their live state.
    tabsAria: "Сторінки сайту",
    tabs: {
      home: "Головна",
      all: "На кожній сторінці",
      promo: "Акції",
      info: "Інформація та картка товару",
      blog: "Блог",
      legal: "Правові",
    },
    schemaTitles: {
      home: "Головна сторінка",
      all: "Будь-яка сторінка",
      promo: "Сторінка «Акції»",
      info: "Сторінка «Інформація»",
      blog: "Сторінка «Блог»",
      legal: "Правова інформація",
    },
    blocks: {
      header: "Шапка",
      headerFull: "Шапка · меню · пошук",
      footer: "Футер · контакти",
      pageBody: "Вміст сторінки",
      tile: "Плитка",
      infoBlocks: "Блоки «Про нас», доставка, оплата",
      faq: "Часті запитання",
      blogFeed: "Стрічка статей",
      legalList: "Список документів",
    },
    schemaNote:
      "Номер блоку = номер у списку праворуч. Сірі блоки (товари, кошик) — з розділів «Товари» й «Категорії».",
    schemaShow: "Показати схему сторінки",
    schemaHide: "Сховати схему сторінки",
    blockAria: (n: number, label: string) => `Блок ${n}: ${label}`,
    // Per-page wording of a zone shared by two tabs.
    contactsFooter: "Контакти у футері",
    contactsFooterWhere: "Низ кожної сторінки",
    announcementEverywhere: "Над шапкою кожної сторінки",
    onSite: "на сайті",
    onSiteAria: (title: string) => `${title} на сайті (нова вкладка)`,
    editAria: (title: string, section: string) =>
      `${title}: редагувати в розділі «${section}»`,
    // Zone state lines.
    shown: (n: number) =>
      n === 0
        ? "нічого не показується"
        : `${n} ${pluralUk(n, ["показується", "показуються", "показуються"])}`,
    scheduled: (n: number) => `${n} заплановано`,
    endsBadge: (date: string, days: number) =>
      `до ${date} · ще ${countLabel(days, ["день", "дні", "днів"])}`,
    startsBadge: (date: string) => `з ${date} — заплановано`,
    carouselTabsState: (n: number, titles: string) =>
      `${countLabel(n, ["вкладка", "вкладки", "вкладок"])}: ${titles}`,
    carouselRailsState: (n: number, titles: string) =>
      `${countLabel(n, ["рядок", "рядки", "рядків"])}: ${titles}`,
    contactParts: {
      phone: "телефон",
      email: "пошта",
      hours: "години",
      messengers: (n: number) =>
        countLabel(n, ["месенджер", "месенджери", "месенджерів"]),
      instagram: "Instagram",
    },
    contactsEmpty: "нічого не заповнено",
    contactsFill: "заповнити",
    seoWarnings: (n: number) =>
      n === 0
        ? "Стан SEO: без попереджень"
        : `Стан SEO: ${countLabel(n, ["попередження", "попередження", "попереджень"])}`,
    seoCheck: "перевірити",
    hubs: (n: number) => countLabel(n, ["хаб", "хаби", "хабів"]),
    promoShown: (n: number, codes: string) =>
      n === 0
        ? "на сторінці немає промокодів"
        : `${n} ${pluralUk(n, ["показується", "показуються", "показуються"])}: ${codes}`,
    promoExpired: (n: number) =>
      `${n} уже ${pluralUk(n, ["закінчився", "закінчилися", "закінчилися"])}`,
    saleProductsState: (n: number) =>
      `${countLabel(n, ["товар", "товари", "товарів"])} зі старою ціною`,
    infoPagesState: (n: number) =>
      `${countLabel(n, ["сторінка", "сторінки", "сторінок"])} опубліковано`,
    legalPagesState: (n: number) =>
      `${countLabel(n, ["документ", "документи", "документів"])} опубліковано`,
    blogState: (n: number) =>
      `${countLabel(n, ["стаття", "статті", "статей"])} опубліковано`,
    // Plan 186 (TASK-664): the «Блоки головної» zone.
    homeBlocksState: (n: number) =>
      `${countLabel(n, ["блок", "блоки", "блоків"])} на сторінці`,
    homeBlocksEmpty: (n: number) =>
      `${countLabel(n, ["блок", "блоки", "блоків"])} без товарів`,
    // TASK-2698: one homepage block's switch — «Підписка на розсилку».
    blockShown: "показується",
    blockHidden: "не показується",
    newsletterPromoWhere:
      "Форма підписки внизу сторінки — вмикається блоком «Підписка на розсилку» на «Головній»",
  },

  // SERP-snippet preview under the meta fields (план 130, TASK-268). A live
  // Google-result mock (title / green URL / description) + char counters + a
  // "blank field = auto-generated" hint, shown under the metaTitle/
  // metaDescription fields on product/category/page forms and the /settings/seo
  // defaults form. The host of the breadcrumb line is NOT a dictionary string:
  // it comes from the environment (`STOREFRONT_HOST`, derived from
  // NEXT_PUBLIC_SITE_URL) so the preview shows the store's own domain instead
  // of an illustrative one. TASK-433 removed the former `urlHost` key — see
  // `shared/config/site.ts` for why the URL parsing lives there and not here.
  seoSnippetPreview: {
    heading: "Перегляд у результатах пошуку Google",
    emptyTitle: "(без заголовка)",
    // `{typed}/{max}` counter shown next to each field's live length.
    counter: (n: number, max: number) => `${n}/${max}`,
    titleCounterAria: (n: number, max: number) =>
      `Довжина SEO-заголовка: ${n} із рекомендованих ${max} символів`,
    descriptionCounterAria: (n: number, max: number) =>
      `Довжина SEO-опису: ${n} із рекомендованих ${max} символів`,
    // Hint line under the mock — copy chosen by which tier resolved the title.
    hintOwn: "Заголовок узято з вашого поля «SEO-заголовок» вище.",
    hintDefault:
      "Поле порожнє — показано заголовок сайту за замовчуванням (розділ «SEO»).",
    hintDerived:
      "Поле порожнє — заголовок згенеровано автоматично з назви за шаблоном сайту.",
    hintEmpty:
      "Заповніть назву або SEO-заголовок, щоб побачити, як сторінка виглядатиме в пошуку Google.",
    // Self-referential preview on /settings/seo (Design Decision 4) — a sample
    // page standing in for "a real page with no title/description of its own".
    // Its notes live in `seoSettingsForm.preview*` since TASK-552.
    samplePageName: "Чохол для iPhone 15",
    samplePageDescription:
      "Надійний силіконовий чохол для iPhone 15 із захистом кутів та підтримкою MagSafe. Доставка по Україні.",
    // Create-mode category breadcrumb placeholder (no real slug yet).
    newCategorySlug: "нова-категорія",
  },

  // «SEO-здоров'я» checklist on /settings/seo (план 131, TASK-269). An at-a-glance
  // health view: how many products/categories/pages rely on auto-generated meta
  // titles (informational, never an error), whether the site-wide defaults are
  // filled (soft amber nudge when empty), and — most importantly — a prominent
  // RED warning when the whole site is hidden from search (noindexSite).
  seoHealth: {
    heading: "Стан SEO",
    subheading:
      "Автоматичні заголовки — це не помилка: вони беруться з назви товару за шаблоном. Власні варто писати для найважливіших сторінок.",
    loadError: "Не вдалося завантажити стан SEO. Спробуйте ще раз.",
    // Auto-title rows — neutral/informational tone, counted `N із M`.
    productsAutoLabel: "Товари з автоматичним SEO-заголовком",
    categoriesAutoLabel: "Категорії з автоматичним SEO-заголовком",
    pagesAutoLabel: "Сторінки з автоматичним SEO-заголовком",
    // TASK-285: page content-gap rows (description missing / thin body). `N із M`.
    gapHint: (count: number, total: number) => `${count} із ${total}`,
    pagesMissingDescriptionLabel: "Сторінки без SEO-опису",
    pagesThinContentLabel: "Сторінки з коротким вмістом (< 300 символів)",
    // Defaults-filled row — soft amber nudge when empty, neutral when filled.
    defaultsFilledLabel: "Заголовок і опис за замовчуванням",
    defaultsFilledYes: "заповнено",
    defaultsFilledNo: "не задано",
    // noindex — the one genuinely urgent, RED state.
    noindexWarningTitle: "Сайт прихований від пошукових систем!",
    // TASK-718: the toggle this used to point at was removed (TASK-307) — the flag
    // is an emergency switch set in the database, so the advice is "call the
    // developer", not an action the operator cannot perform here.
    noindexWarningBody:
      "Зараз увесь магазин не показується в Google та інших пошукових системах. Це аварійний перемикач, який вмикають у базі даних, а не в адмінці, — тут його не зняти. Якщо це робочий магазин, негайно зверніться до розробника, інакше клієнти не знайдуть вас у пошуку.",
    noindexOkLabel: "Сайт видимий для пошукових систем",
    // Outbound eyeball links to what the storefront actually serves.
    linksHeading: "Службові файли:",
    robotsLink: "robots.txt",
    sitemapLink: "sitemap.xml",
    llmsLink: "llms.txt",
    openLinkAria: (name: string) => `Відкрити ${name} у новій вкладці`,
    // TASK-1053 (Н2): «Заповнити ↓» — down to the default title field.
    fillDefaults: "Заповнити",
  },

  // --- Recommendation carousels — list / CRUD (TASK-139) ----------------------
  carousels: {
    navLabel: "Каруселі",
    metaTitle: "Каруселі — Адмін",
    metaTitleNew: "Створення каруселі — Адмін",
    metaTitleEdit: "Редагування каруселі — Адмін",
    heading: "Каруселі рекомендацій",
    add: "Додати карусель",
    loadError: "Не вдалося завантажити каруселі. Спробуйте ще раз.",
    empty: "Каруселей ще немає. Створіть свою першу карусель.",
    colTitle: "Заголовок",
    colStatus: "Статус",
    sourceLabels: {
      BESTSELLING: "Хіти продажів",
      NEWEST: "Новинки",
      ON_SALE: "Акційні",
      CATEGORY: "Категорія",
      MANUAL: "Вибрані вручну",
    },
    statusLabels: {
      DRAFT: "Чернетка",
      SCHEDULED: "Заплановано",
      PUBLISHED: "Опубліковано",
    },
    // TASK-430: the scheduled badge carries the date, like pages/blog/banners.
    statusScheduledOn: (date: string) => `Заплановано на ${date}`,
    publish: "Опублікувати",
    unpublish: "Зняти з публікації",
    back: "← Каруселі",
    createHeading: "Нова карусель",
    editHeading: "Редагування каруселі",
    createSubmit: "Створити карусель",
    loadOneError: "Не вдалося завантажити карусель. Спробуйте ще раз.",
    toastCreated: "Карусель створено",
    toastCreateFailed: "Не вдалося створити карусель",
    toastUpdated: "Карусель оновлено",
    toastUpdateFailed: "Не вдалося оновити карусель",
    toastPublished: "Карусель опубліковано",
    toastUnpublished: "Карусель знято з публікації",
    toastStatusFailed: "Не вдалося змінити статус каруселі",
    toastDeleted: "Карусель видалено",
    toastDeleteFailed: "Не вдалося видалити карусель",

    // TASK-428: a drag-reorderable grid — the hand-typed «Порядок» column and its
    // form field are gone. ONE list since TASK-660: the homepage order belongs to
    // the homepage blocks, so this order is the list's only.
    gridLabel: "Каруселі — порядок",
    reorderHint:
      "Порядок у цьому списку — лише для зручності. Де карусель стоїть на головній, вирішують блоки головної. Перетягніть рядок за ⠿.",

    // Wave 198 (TASK-1074, CarouselsProposal КР1–КР4).
    searchPlaceholder: "Назва каруселі…",
    sourceAuto: (source: string) => `${source} · автоматично`,
    sourceCategory: (name: string) => `Категорія «${name}»`,
    shows: (count: number) => `показує ${count}`,
    colShows: "Скільки показує",
    duplicate: "Дублювати",
    duplicateTitle: (title: string) => `${title} (копія)`,
    toastDuplicated: "Копію збережено як чернетку — вона в кінці списку",
    toastDuplicateFailed: "Не вдалося продублювати карусель",
    toastDuplicateItemsFailed:
      "Копію створено чернеткою, але без списку товарів. Відкрийте її й додайте товари — повторне «Дублювати» створить ще одну копію.",
    deleteAction: "Видалити…",
    deleteTitle: (title: string) => `Видалити карусель «${title}»?`,
    deleteConfirmLabel: "Видалити карусель",
    toastItemsFailed:
      "Карусель збережено, але список товарів — ні. Відкрийте її й спробуйте ще раз.",
    // TASK-660: one text instead of the tab / rail pair — a carousel no longer
    // knows where it stands; the homepage blocks pointing at it do.
    deleteDescription: (title: string) =>
      `Цю дію не можна скасувати. Карусель «${title}» зникне з головної — з усіх блоків і вкладок, де вона стоїть. Якщо вона ще знадобиться — краще «Зняти з публікації».`,

    // Plan 186 (TASK-664, ДН-4.11–4.14): where a carousel stands on the homepage
    // replaced the placement sections — a column, the trap highlight, and the
    // «Додати на головну» action.
    colHome: "На головній",
    homeNone: "ні",
    homeMobile: (where: string) => `На головній: ${where}`,
    homeLinkAria: (where: string) => `${where} — керувати на «Головна»`,
    homeTrap: "Опублікована, але на сайті її ніде немає",
    addToHome: "Додати на головну",
    // ДН-4.11: the info row above the list — drawn only with the column.
    homeIntro:
      "Карусель — це набір товарів. Де її показати, вирішується на екрані «Головна»: окремим рядком або вкладкою в блоці. Розділів «Вкладка в блоці «Популярне»» і «Окремий рядок» більше немає — їх замінила колонка «На головній».",
    // TASK-2673: a stale 409 on publish / unpublish from the list (Rule 8d).
    toastStatusStale:
      "Карусель щойно змінив інший співробітник — список оновлено",
  },

  // --- Recommendation carousel form (TASK-139) --------------------------------
  carouselForm: {
    title: "Заголовок",
    source: "Звідки товари",
    sourceOptions: {
      BESTSELLING: "Хіти продажів",
      NEWEST: "Новинки",
      ON_SALE: "Акційні",
      CATEGORY: "Категорія",
      MANUAL: "Вибрані вручну",
    },
    category: "Категорія",
    categoryPlaceholder: "Оберіть категорію",
    itemLimit: "Скільки товарів показувати",
    itemLimitHint: "Від 1 до 24.",
    status: "Публікація",
    statusDraft: "Чернетка",
    statusScheduled: "Заплановано",
    statusPublished: "Опубліковано",
    scheduledAt: "Дата публікації",
    scheduledAtHint:
      "Карусель автоматично опублікується у вказаний час (для статусу «Заплановано»).",
    submit: "Зберегти карусель",
    errors: {
      titleRequired: "Вкажіть заголовок",
      titleMax: "Заголовок має містити не більше 255 символів",
      categoryRequired: "Оберіть категорію для джерела «Категорія»",
      itemLimitRange: "Кількість товарів має бути цілим числом від 1 до 24",
      scheduledAtRequired: "Вкажіть дату публікації для запланованої каруселі",
      // TASK-1984: the API would publish a past schedule at once, silently.
      scheduledAtPast:
        "Цей час уже минув. Оберіть момент у майбутньому або статус «Опубліковано».",
    },

    // Wave 198 (TASK-1074, CarouselsProposal КР5–КР8).
    sectionMain: "Основне",
    titleHint:
      "Так карусель підписана на головній: назва вкладки або заголовок рядка.",
    sourceDescriptions: {
      BESTSELLING: "Сайт сам бере найпопулярніші",
      NEWEST: "Останні додані товари",
      ON_SALE: "Товари зі знижкою",
      CATEGORY: "Товари обраної категорії",
      MANUAL: "Ви обираєте товари й порядок",
    },
    stepDown: "Менше",
    stepUp: "Більше",
    livePreview: (count: number) =>
      `Зараз на сайті — ${countLabel(count, ["товар", "товари", "товарів"])}, порядок задає сайт`,
    barNew: "Нова карусель ще не збережена",
    barErrors: (count: number) =>
      `Не збережено: ${countLabel(count, ["поле", "поля", "полів"])} з помилками`,

    // Plan 186 (TASK-664, ДН-4.13): «Місце на головній» is no field any more —
    // a read-only row says where the carousel stands and links to /home.
    homeLabel: "На головній:",
    homeNone: "ні",
    homeNoneHint:
      "Опублікована карусель сама на головній не зʼявляється — її треба поставити блоком.",
    homeManage: "Керувати на «Головна»",
    homeFieldGone:
      "Поля «Місце на головній» більше немає: де й чи показувати карусель — вирішується на «Головна».",
  },

  // --- MANUAL carousel item picker (TASK-139) ----------------------------------
  carouselItems: {
    heading: "Товари каруселі",
    hint: "Порядок у списку — порядок на сайті. Перетягніть за ⠿.",
    // Only what `GET /products/admin/list` searches: name, description, SKU.
    searchPlaceholder: "Назва або SKU…",
    searchEmpty: "Нічого не знайдено",
    searchError: "Не вдалося виконати пошук. Спробуйте ще раз.",
    addLabel: "Додати",
    alreadyAdded: "У каруселі",
    removeAria: (name: string) => `Прибрати «${name}» з каруселі`,
    emptyHint:
      "Товарів ще немає. Знайдіть і додайте їх через пошук — список можна скласти до першого збереження.",
    loadError: "Не вдалося завантажити товари каруселі. Спробуйте ще раз.",
    inactiveBadge: "Неактивний",
    // AD-CNT-25 (TASK-429): for every source except «Вибрані вручну» this section
    // used to render NOTHING at all, so the operator concluded that reordering was
    // broken rather than inapplicable. Now it says what is actually true.
    autoHeading: "Порядок задає сайт автоматично",
    autoHint: (sourceLabel: string) =>
      `Ця карусель наповнюється автоматично — джерело «${sourceLabel}». Сайт сам обирає товари та їхню послідовність, тому вручну переставляти їх немає де.`,
    autoSwitchHint:
      "Щоб самому обрати товари й задати їх порядок, виберіть «Вибрані вручну» — список з'явиться одразу, без збереження.",

    // Wave 198 (TASK-1074, CarouselsProposal КР5/КР6).
    searchHint:
      "Почніть вводити — знайдені товари з'являться тут. Уже додані позначено «У каруселі».",
    inStock: (count: number) => `в наявності ${count} шт.`,
    outOfStock: "немає в наявності",
    keyboardHint:
      "На значку ⠿ стрілки вгору й вниз змінюють місце товару, Home і End — на початок і в кінець.",
  },

  // --- Generic drag-and-drop / keyboard reorder tree (TASK-291, plan 158 §7.3–§7.4) ---
  // Entity-agnostic on purpose: the same strings serve the flat sortable lists
  // (banners / blog-categories / device-brands) once they adopt the primitive.
  reorderTree: {
    instructionsLong:
      "Це дерево категорій. Стрілки вгору й вниз — переходити між рядками, вправо — розгорнути, вліво — згорнути. Щоб перемістити категорію, натисніть Пробіл: далі стрілки вгору й вниз змінюють позицію, вліво й вправо — рівень вкладеності, Enter підтверджує, Escape скасовує. Швидкі клавіші без режиму переміщення: Alt+Shift+стрілки вгору/вниз — позиція, Alt+Shift+стрілки вліво/вправо — рівень. Ті самі дії доступні в меню «Дії» кожного рядка.",
    instructionsShort:
      "Пробіл — узяти для переміщення. Меню „Дії“ — перемістити без перетягування.",
    handleLabel: (name: string) => `Перемістити „${name}“`,

    announce: {
      grabbed: (
        name: string,
        pos: number,
        size: number,
        level: number,
        parent: string,
      ) =>
        `Взято «${name}». Позиція ${pos} з ${size}, рівень ${level}, у категорії «${parent}». Стрілки вгору й вниз — змінити позицію, вліво й вправо — змінити рівень, Enter — підтвердити, Escape — скасувати.`,
      grabbedRoot: (name: string, pos: number, size: number) =>
        `Взято «${name}». Позиція ${pos} з ${size}, кореневий рівень. Стрілки вгору й вниз — змінити позицію, вправо — зробити підкатегорією, Enter — підтвердити, Escape — скасувати.`,
      moved: (name: string, pos: number, size: number, parent: string) =>
        `„${name}“ — позиція ${pos} з ${size}, у категорії „${parent}“.`,
      movedRoot: (name: string, pos: number, size: number) =>
        `„${name}“ — позиція ${pos} з ${size}, кореневий рівень.`,
      indented: (
        name: string,
        parent: string,
        pos: number,
        size: number,
        level: number,
      ) =>
        `„${name}“ тепер підкатегорія „${parent}“. Позиція ${pos} з ${size}, рівень ${level}.`,
      outdented: (
        name: string,
        parent: string,
        pos: number,
        size: number,
        level: number,
      ) =>
        `„${name}“ піднято на рівень вище — тепер підкатегорія „${parent}“. Позиція ${pos} з ${size}, рівень ${level}.`,
      outdentedRoot: (name: string, pos: number, size: number) =>
        `„${name}“ піднято на кореневий рівень. Позиція ${pos} з ${size}.`,
      atTop: "Це вже перша позиція.",
      atBottom: "Це вже остання позиція.",
      cannotIndentNoSibling:
        "Немає категорії, у яку можна вкласти — це перша серед сусідніх.",
      cannotIndentMaxDepth:
        "Максимальна глибина — чотири рівні. Глибше вкласти не можна.",
      cannotOutdentRoot: "Це вже кореневий рівень.",
      tabBlocked:
        "Спершу завершіть переміщення: Enter — підтвердити, Escape — скасувати.",
      autoExpanded: (parent: string, count: number) =>
        `„${parent}“ розгорнуто, підкатегорій: ${count}.`,
      saving: "Зберігаю зміни…",
      busyRefused: "Зачекайте, попереднє переміщення ще зберігається.",
      committed: (
        name: string,
        newPos: number,
        newSize: number,
        newParent: string,
        oldPos: number,
        oldSize: number,
        oldParent: string,
      ) =>
        `„${name}“ переміщено. Тепер: позиція ${newPos} з ${newSize} у категорії „${newParent}“. Було: позиція ${oldPos} з ${oldSize} у категорії „${oldParent}“. Щоб повернути, скористайтеся кнопкою „Скасувати останнє переміщення“.`,
      committedNoop: (
        name: string,
        pos: number,
        size: number,
        parent: string,
      ) =>
        `„${name}“ залишено на місці: позиція ${pos} з ${size} у категорії „${parent}“.`,
      cancelled: (name: string, pos: number, size: number, parent: string) =>
        `Переміщення скасовано. „${name}“ повернуто на позицію ${pos} з ${size} у категорії „${parent}“.`,
      searchLocked: "Пошук активний. Очистіть пошук, щоб змінювати порядок.",
      undone: "Переміщення скасовано.",
      // The server tree was REPLACED while a row was held in move mode (another
      // admin's write, or this operator's own status toggle refetching). The
      // uncommitted preview was built on a tree that no longer exists, so the
      // grab is dropped rather than committed against stale sibling lists.
      treeChangedDuringMove:
        "Дерево категорій змінилося. Переміщення скасовано — почніть заново.",
      // Spoken POLITELY after the assertive CATEGORY_TREE_STALE alert (§7.3):
      // the operator's node is re-focused at its refetched location and its new
      // position is read out. Carries the level, unlike `moved`.
      positionAfterConflict: (
        name: string,
        pos: number,
        size: number,
        level: number,
        parent: string | null,
      ) =>
        parent === null
          ? `„${name}“ — позиція ${pos} з ${size}, рівень ${level}, кореневий рівень.`
          : `„${name}“ — позиція ${pos} з ${size}, рівень ${level}, у категорії „${parent}“.`,
    },

    // Assertive region (rejections only) — one string per backend error code.
    // The client NEVER announces a raw backend message and NEVER leaves the
    // region empty: an unrecognised code falls back to `rejectedUnknown`.
    rejected: {
      CATEGORY_CYCLE: (name: string, target: string) =>
        `Не можна перемістити „${name}“ всередину власної підкатегорії „${target}“. Позицію не змінено.`,
      CATEGORY_MAX_DEPTH:
        "Максимальна глибина дерева — чотири рівні. Переміщення скасовано.",
      CATEGORY_SELF_PARENT: (name: string) =>
        `Категорію „${name}“ не можна зробити батьківською для самої себе. Переміщення скасовано.`,
      CATEGORY_DUPLICATE_ID: (name: string) =>
        `Помилка запиту: категорія „${name}“ вказана двічі. Переміщення скасовано.`,
      // TASK-2607: the missing category is whichever one another tab removed —
      // the dragged row, its new parent or a sibling — so no name is guessed.
      CATEGORY_NOT_FOUND:
        "Однієї з категорій, яких стосується переміщення, більше немає — можливо, її щойно видалив інший адміністратор. Дерево оновлено — повторіть переміщення.",
      CATEGORY_TREE_STALE:
        "Дерево категорій змінив інший адміністратор. Список оновлено — повторіть переміщення.",
    },
    rejectedUnknown: (name: string) =>
      `Не вдалося перемістити „${name}“. Дерево оновлено.`,
    saveFailed: (name: string) =>
      `Не вдалося зберегти переміщення „${name}“. Попередній порядок відновлено. Спробуйте ще раз.`,
  },

  // --- Generic drag-and-drop / keyboard reorder for FLAT lists (TASK-295) ------
  // Banners, blog categories and device brands share these strings verbatim.
  //
  // NOUN-FREE ON PURPOSE. Ukrainian declines nouns by case, so a string cannot
  // take the resource noun as a parameter and still be grammatical in every slot
  // («Взято банер» / «позиція банера» / «у банері»). The strings therefore speak
  // about the ROW, never about the thing in it — exactly as `reorderTree` avoids
  // saying "category" outside its own, category-only sentences. The row's own
  // name is quoted, and a quoted proper name does not decline.
  reorderList: {
    instructionsLong:
      "Це список із упорядкуванням. Стрілки вгору й вниз — переходити між рядками. Щоб перемістити рядок, натисніть Пробіл: далі стрілки вгору й вниз змінюють позицію, Home і End — на початок і в кінець, Enter підтверджує, Escape скасовує. Рядки також можна перетягувати мишею за значок ліворуч.",
    instructionsShort: "Пробіл — узяти рядок для переміщення.",
    handleLabel: (name: string) => `Перемістити „${name}“`,
    undo: "Скасувати останнє переміщення",
    searchLabel: "Пошук у списку",
    searchPlaceholder: "Пошук…",
    searchLockedHint:
      "Поки активний пошук, порядок змінювати не можна: видимий порядок не збігається зі справжнім. Очистіть пошук.",
    emptyMatch: (query: string) => `Нічого не знайдено за запитом «${query}».`,

    announce: {
      grabbed: (name: string, pos: number, size: number) =>
        `Рядок „${name}“ узято. Позиція ${pos} з ${size}. Стрілки вгору й вниз — змінити позицію, Enter — підтвердити, Escape — скасувати.`,
      moved: (name: string, pos: number, size: number) =>
        `„${name}“ — позиція ${pos} з ${size}.`,
      atTop: "Це вже перша позиція.",
      atBottom: "Це вже остання позиція.",
      // Unreachable in a flat list (there is no depth to refuse), but the region
      // must never go silent on a refusal.
      cannotMove: "Перемістити сюди не можна.",
      tabBlocked:
        "Спершу завершіть переміщення: Enter — підтвердити, Escape — скасувати.",
      saving: "Зберігаю зміни…",
      busyRefused: "Зачекайте, попереднє переміщення ще зберігається.",
      committed: (
        name: string,
        newPos: number,
        newSize: number,
        oldPos: number,
        oldSize: number,
      ) =>
        `„${name}“ переміщено. Тепер: позиція ${newPos} з ${newSize}. Було: позиція ${oldPos} з ${oldSize}. Щоб повернути, скористайтеся кнопкою „Скасувати останнє переміщення“.`,
      committedNoop: (name: string, pos: number, size: number) =>
        `„${name}“ залишено на місці: позиція ${pos} з ${size}.`,
      cancelled: (name: string, pos: number, size: number) =>
        `Переміщення скасовано. „${name}“ повернуто на позицію ${pos} з ${size}.`,
      searchLocked: "Пошук активний. Очистіть пошук, щоб змінювати порядок.",
      undone: "Переміщення скасовано.",
      listChangedDuringMove:
        "Список змінився. Переміщення скасовано — почніть заново.",
      positionAfterConflict: (name: string, pos: number, size: number) =>
        `„${name}“ — позиція ${pos} з ${size}.`,
    },

    // Assertive region (rejections only) — one string per backend error code
    // (`REORDER_*`, shared by all three flat endpoints). The client NEVER
    // announces a raw backend message and NEVER leaves the region empty.
    rejected: {
      REORDER_DUPLICATE_ID: (name: string) =>
        `Помилка запиту: рядок „${name}“ вказано двічі. Переміщення скасовано.`,
      // TASK-2607: the missing row is whichever one another tab removed, not
      // necessarily the dragged one — so the message names no row.
      REORDER_NOT_FOUND:
        "Одного з рядків більше немає у списку — можливо, його щойно видалив інший адміністратор. Список оновлено — повторіть переміщення.",
      REORDER_STALE:
        "Список змінив інший адміністратор. Список оновлено — повторіть переміщення.",
    },
    rejectedUnknown: (name: string) =>
      `Не вдалося перемістити „${name}“. Список оновлено.`,
    saveFailed: (name: string) =>
      `Не вдалося зберегти переміщення „${name}“. Попередній порядок відновлено. Спробуйте ще раз.`,

    // Wave 198 (TASK-963): the toast that follows a move, carrying «Скасувати»
    // (BlogCategoriesProposal КБ2: «…переміщено на друге місце»). Still
    // noun-free: the ordinal agrees with «місце», never with the row's noun.
    // The persistent «Скасувати останнє переміщення» control stays as well.
    movedToast: {
      neutral: "Порядок змінено.",
      moved: (name: string, pos: number, size: number) => {
        const ordinals = [
          "перше",
          "друге",
          "третє",
          "четверте",
          "п’яте",
          "шосте",
          "сьоме",
          "восьме",
          "дев’яте",
          "десяте",
        ];
        return pos >= 1 && pos <= ordinals.length
          ? `«${name}» переміщено на ${ordinals[pos - 1]} місце.`
          : `«${name}» переміщено: позиція ${pos} з ${size}.`;
      },
    },
  },

  // --- Спільні SEO-поля сутностей: теги + OG-картинка (TASK-437) ---------------
  // Один блок на чотири форми (товар, категорія, сторінка, стаття): формулювання
  // про «це не meta keywords» мусить бути однаковим скрізь — інакше в одній формі
  // воно з часом перетвориться на обіцянку ранжування, якої поле не дає.
  seoFields: {
    keywords: "Теги (для пошуку всередині магазину)",
    keywordsPlaceholder: "чохол, magsafe, ударостійкий",
    keywordsHint:
      "Через кому. Це НЕ мета-тег keywords для Google — його пошукові системи ігнорують ще з 2009 року, і ми його не виводимо. Це внутрішні теги: слова, якими товар шукають у магазині та за якими його впізнають AI-асистенти, якщо їх немає в назві й описі.",
    ogImage: "Картинка для соцмереж (OG)",
    ogImageHint:
      "Показується, коли посиланням діляться у Facebook, Telegram чи Viber. Розмір 1200×630. Якщо порожньо — береться власне зображення сторінки, потім загальна картинка з розділу «SEO».",
    errors: {
      keywordsCount: (max: number) => `Не більше ${max} тегів`,
      keywordLength: (max: number) =>
        `Один тег має містити не більше ${max} символів`,
      ogImageUrl: "Вкажіть коректний URL картинки (http:// або https://)",
      // TASK-1984: `IsOgImageField`'s @MaxLength(OG_IMAGE_MAX_LENGTH).
      ogImageMax: (max: number) =>
        `Посилання на картинку задовге (максимум ${max} символів)`,
      // TASK-811: one copy for all eight entity forms (was eight/five copies,
      // one of which had already drifted to a different wording).
      slugPattern: "Використовуйте малі літери, цифри та поодинокі дефіси",
      metaTitleMax: "SEO-заголовок має містити не більше 255 символів",
      metaDescriptionMax: "SEO-опис має містити не більше 500 символів",
    },
    // TASK-728: the OG field takes a FILE or a media-library pick — the same
    // paths the neighbouring image fields offer (TASK-2477: no link).
    ogImageUpload: {
      alt: "Картинка для соцмереж",
      empty: "Картинку ще не задано — соцмережі візьмуть автоматичну.",
      upload: "Завантажити файл",
      replace: "Замінити файл",
      remove: "Прибрати",
      removeTitle: "Прибрати картинку для соцмереж?",
      removeDescription:
        "Поле очиститься, і після збереження соцмережі покажуть автоматичну картинку. Сам файл залишиться у сховищі.",
      hint: "JPEG, PNG, WebP або GIF — до 20 МБ, найкраще 1200×630. Або виберіть із медіатеки.",
      toastUploaded: "Картинку завантажено — не забудьте зберегти зміни",
      errorTooLarge:
        "Файл завеликий — максимум 20 МБ. Стисніть зображення і спробуйте ще раз.",
      errorUnsupportedType:
        "Непідтримуваний формат. Дозволені JPEG, PNG, WebP і GIF.",
      errorGeneric: "Не вдалося завантажити файл. Спробуйте ще раз.",
    },
    // Starts with the visible «З медіатеки» (WCAG 2.5.3 label in name); tells
    // it apart from the other picker in the same form.
    ogImagePickerAria: "З медіатеки — картинка для соцмереж",
  },

  // --- Синоніми пошуку (TASK-559) ----------------------------------------------
  // Секція на /settings/search. Пишемо для оператора без технічного бекграунду:
  // «синонім» пояснено прикладом, а обмеження рушія (одне слово, без дефісів)
  // сказано до того, як форма його відхилить.
  searchSynonyms: {
    heading: "Синоніми",
    defaultNote:
      "Зараз діє стандартний список магазину. Змініть його й збережіть — і пошук працюватиме за вашим.",
    termsLabel: (n: number) => `Група ${n}`,
    termsPlaceholder: "чохол, чохли, case, cases",
    termsHint:
      "Через кому. Кожне слово — одне слово без пробілів, дефісів і апострофів; великі літери не мають значення.",
    addGroup: "Додати групу",
    empty:
      "Жодної групи. Порожній список не зберігається: «Зберегти» поверне стандартний список магазину. Додайте групу, щоб пошук працював за вашим.",
    submit: "Зберегти",
    saving: "Збереження…",
    restoreDefaults: "Повернути стандартний список",
    restoreTitle: "Повернути стандартний список?",
    restoreDescription:
      "Ваші групи буде видалено, і пошук знову працюватиме за вбудованим словником магазину.",
    restoreConfirm: "Повернути",
    reindexNote:
      "Нові синоніми діють одразу для правильно написаних слів. Щоб їх знаходило і з помилками («чохл»), після збереження натисніть «Перебудувати покажчик» вище.",
    loading: "Завантажуємо синоніми…",
    loadError: "Не вдалося завантажити синоніми. Спробуйте оновити сторінку.",
    toastSaved: "Синоніми збережено",
    notApplied:
      "Синоніми збережено, але пошуковий сервіс зараз недоступний — вони запрацюють після його перезапуску або перебудови покажчика.",
    toastRestored: "Повернуто стандартний список",
    toastFailed: "Не вдалося зберегти синоніми",
    errors: {
      tooFew: "У групі мають бути щонайменше два різні слова",
      tooMany: (max: number) => `Не більше ${max} слів в одній групі`,
      notOneWord: (term: string) =>
        `«${term}» — не одне слово: приберіть пробіли, дефіси й апострофи`,
      tooLong: (max: number) => `Одне слово — не довше ${max} символів`,
      tooManyGroups: (max: number) => `Не більше ${max} груп`,
    },
    // Saving a list with no groups left is the server's «restore the defaults»,
    // so it goes through the same confirmation with its own explanation.
    emptySaveDescription:
      "У списку не лишилося жодної групи. Порожній список магазин не зберігає — пошук знову працюватиме за вбудованим словником, і його групи з'являться тут.",
    // Хвиля 198 (TASK-1053, Н3): groups as a chip grid.
    countHint: (n: number) =>
      `${countLabel(n, ["група", "групи", "груп"])} · слова в одній групі пошук вважає однаковими`,
    groupActionsAria: (n: number) => `Дії з групою ${n}`,
    editGroup: "Змінити",
    removeGroup: "Видалити",
    doneEditing: "Готово",
    searchPlaceholder: "Знайти слово серед синонімів…",
    searchAria: "Знайти слово серед синонімів",
    noMatches: (query: string) => `Немає груп зі словом «${query}».`,
    shownOf: (shown: number, total: number) => `Показано ${shown} з ${total}`,
    showAll: "показати всі",
    restoreHint:
      "Стандартний список магазину можна повернути в меню «⋯» розділу.",
    sectionMenuAria: "Інші дії з синонімами",
    // «Незбережені зміни: синоніми (2 групи)».
    dirtyLabel: (changed: number) =>
      changed > 0
        ? `синоніми (${countLabel(changed, ["група", "групи", "груп"])})`
        : "синоніми",
    // TASK-2537: the list is saved whole, so «keep mine» is not a merge.
    staleKeepMineHint:
      "«Залишити мої зміни» збереже ваш список цілком — замість списку колеги, без злиття груп.",
  },

  // --- Канон примітивів (хвиля 198) -------------------------------------------
  // Strings owned by the shared/ui primitives themselves — not by any screen.
  canon: {
    // toast.undo — the action on a «done, can be undone» toast.
    undo: "Скасувати",
    // ErrorState
    retry: "Повторити",
    errorTitle: "Не вдалося завантажити дані",
    // PasswordInput
    showPassword: "Показати пароль",
    hidePassword: "Сховати пароль",
    // PasswordRequirements — mirrors shared/lib/password-policy (STAFF rule).
    passwordRequirementsLabel: "Вимоги до пароля",
    passwordMinLength: (min: number) =>
      `Щонайменше ${countLabel(min, ["символ", "символи", "символів"])}`,
    passwordUppercase: "Велика літера",
    passwordLowercase: "Мала літера",
    passwordDigit: "Цифра",
    requirementMet: "виконано",
    requirementUnmet: "ще ні",
    // Stepper — read after the step title.
    stepDone: "виконано",
    stepSkipped: "пропущено",
    stepNotDone: "не виконано",
    // FormActionsBar (sticky variant)
    unsavedChanges: (sections: string) => `Незбережені зміни: ${sections}`,
    discardChanges: "Скасувати зміни",
    // CollapsibleSection
    expand: "Розгорнути",
    collapse: "Згорнути",
    // SortableTree drop hints: the pill on a «nest» target, and what a screen
    // reader hears while the pointer decides between nesting and placing.
    treeNestInto: (name: string) => `Вкласти в «${name}»`,
    treePlaceBefore: (name: string) => `Поставити перед «${name}»`,
    treePlaceAfter: (name: string) => `Поставити після «${name}»`,
    // StaleWritePanel — a save refused as stale (409 STALE_WRITE, TASK-2537).
    staleWriteTitle: "Запис змінився",
    staleWriteBody:
      "Цей запис змінив інший співробітник, поки ви редагували. Ваші зміни не збережено.",
    staleWriteReload: "Перечитати",
    staleWriteReloadHint:
      "«Перечитати» покаже збережену версію, ваші правки буде відкинуто.",
    staleWriteKeepMine: "Залишити мої зміни",
    staleWriteFetchFailed:
      "Не вдалося завантажити свіжу версію — спробуйте ще раз",
    // Unsaved-changes guard — leaving a dirty form (TASK-2538).
    unsavedLeaveTitle: "Вийти без збереження?",
    unsavedLeaveBody: "Зміни на цій сторінці не збережено.",
    unsavedLeaveConfirm: "Вийти",
    unsavedLeaveStay: "Залишитися",
  },

  // Спільний редактор тексту (`shared/ui/rich-text-editor`) — картинки в тексті
  // сторінок, статей і описів товарів (хвиля 198, RichTextEditorProposal
  // РЕ1–РЕ7, TASK-1071). Розміру, вирівнювання й підпису тут немає навмисно:
  // санітайзер API тримає лише `img[src, alt]`, і все інше зникло б після
  // збереження.
  richTextEditor: {
    imageMenu: "Зображення",
    imageFromLibrary: "З медіатеки…",
    imageUpload: "Завантажити з комп’ютера…",
    imageByUrl: "За посиланням…",
    imageMenuHint:
      "Або перетягніть файл прямо в текст чи вставте його (Ctrl+V). Картинка стане там, де курсор, і одразу потрапить до медіатеки.",
    // «За посиланням…» — рядок під тулбаром, як у посилань.
    imageUrlGroup: "Вставлення зображення за посиланням",
    imageUrlLabel: "Адреса зображення",
    imageUrlHint:
      "Сайт показує картинки лише з медіатеки магазину й дозволених адрес — з інших сайтів картинка зникне після збереження. Надійніше завантажити файл у медіатеку.",
    imageUrlInvalid:
      "Дозволені лише адреси https://, http:// або адреса всередині сайту (/images/…).",
    apply: "Застосувати",
    // Заглушка на місці картинки, поки файл вантажиться.
    uploadingPlaceholder: (
      name: string,
      size: string | null,
      percent: number | null,
    ) =>
      [`Завантажуємо ${name}`, size, percent === null ? null : `${percent}%`]
        .filter(Boolean)
        .join(" · "),
    uploadingHint:
      "Можна писати далі — картинка стане сюди, щойно завантажиться.",
    uploaded: "Зображення додано в текст і до медіатеки",
    uploadFailed: (name: string, reason: string) => `${name}: ${reason}`,
    uploadFailedGeneric: "Не вдалося завантажити. Спробуйте ще раз.",
    dropActive: "Відпустіть, щоб вставити в текст",
    dropHint: "Картинка стане там, де лінія курсора",
    // Вибрана картинка.
    imagePanelAria: "Вибране зображення",
    altEdit: "Опис…",
    altLabel: "Опис зображення",
    altHint:
      "Для тих, хто не бачить картинку, і для пошуку Google: що саме на фото. За замовчуванням беремо опис із медіатеки.",
    altDecorative: "Декоративна — опис не потрібен",
    replace: "Замінити…",
    remove: "Прибрати",
    noAlt: "Без опису",
    imageCount: (count: number) =>
      countLabel(count, ["зображення", "зображення", "зображень"]),
  },

  // Wave 198 (TASK-1073, BannersProposal БН6): «Куди веде кнопка» chosen from
  // the site's own sections, categories and products instead of a typed URL.
  // It stores the SAME address string the field always held.
  linkPicker: {
    placeholder: "Оберіть сторінку, категорію чи товар…",
    tabSection: "Розділ",
    tabCategory: "Категорія",
    tabProduct: "Товар",
    tabCustom: "Своє",
    sectionCatalog: "Каталог",
    sectionPromo: "Акції",
    sectionCategories: "Усі категорії",
    sectionBlog: "Блог",
    sectionInfo: "Довідка",
    sectionContact: "Контакти",
    noteCatalog: "весь каталог",
    notePromo: "товари зі знижкою",
    noteCategories: "список категорій",
    noteBlog: "статті блогу",
    noteInfo: "довідкові сторінки",
    noteContact: "форма зв'язку",
    leadsTo: "Веде на",
    categorySearch: "Назва категорії…",
    productSearch: "Назва товару…",
    productSearchHint: "Почніть вводити назву товару.",
    customLabel: "Своя адреса",
    customPlaceholder: "/products або https://…",
    customApply: "Застосувати",
    clear: "Прибрати посилання",
    empty: "Нічого не знайдено.",
    loading: "Завантаження…",
    loadError: "Не вдалося завантажити список. Спробуйте ще раз.",
    footerHint:
      "«Розділ» — Каталог, Акції, Блог…; «Своє» — будь-яка адреса, заходить у поле, як зараз.",
  },

  // Огляд товару `/products/preview/[slug]` (хвиля 198, ProductPreviewProposal
  // ПП1–ПП10, TASK-1087): службовий огляд — склад, видимість, SEO, група,
  // історія. Як товар бачить покупець — «Подивитись на сайті» (TASK-670).
  productOverview: {
    heading: "Огляд товару",
    back: "Товари",
    breadcrumbAria: "Навігація",
    onSite: "На сайті",
    hidden: "Прихований",
    copyAddress: "Копіювати адресу",
    addressCopied: "Адресу скопійовано.",
    copyFailed:
      "Не вдалося скопіювати — браузер не дав доступу до буфера обміну.",
    viewOnSite: "Подивитись на сайті",
    edit: "Редагувати",
    intro:
      "Службовий огляд: склад, видимість, SEO та історія змін. Як товар бачить покупець — «Подивитись на сайті» (для опублікованого товару).",
    hiddenLead: "Покупці не бачать цей товар:",
    hiddenWhyOff: "його вимкнено. Нижче — як він виглядатиме після увімкнення.",
    hiddenWhyCategory: (name: string) =>
      `прихована його категорія «${name}». Увімкнений сам товар цього не змінить — змініть категорію або перенесіть товар.`,
    photoAlt: (name: string, n: number) => `${name} — фото ${n}`,
    photoThumbAria: (n: number) => `Показати фото ${n}`,
    noPhotos: "Фото немає",
    noPhotosHint:
      "На вітрині замість фото буде заглушка. Додайте фото у формі товару.",
    discount: (percent: number) => `−${percent}%`,
    sku: "Артикул",
    skuMissing: "— не задано",
    brand: "Бренд",
    category: "Категорія",
    addons: "Додаткові послуги",
    description: "Опис",
    descriptionEmpty:
      "Опису немає — на сторінці товару цей блок буде порожнім.",
    specs: "Характеристики",
    specsEmpty:
      "Не заповнено — у фільтрах каталогу товар не знайдуть за кольором чи матеріалом.",
    compat: "Сумісність",
    compatEmpty:
      "Не прив'язано до пристроїв — у «Підібрати до свого пристрою» товар не з'явиться.",
    visibility: "Видимість на сайті",
    visEnabled: "Увімкнено",
    visDisabled: "Вимкнено",
    visNotDeleted: "Не видалено",
    visCategoryShown: (name: string) => `Категорія «${name}» показується`,
    visCategoryHidden: (name: string) => `Категорія «${name}» прихована`,
    visCategoryUnknown: (name: string) => `Категорія «${name}»`,
    visFixEnable: "Увімкнути →",
    visFixCategory: "Відкрити категорію →",
    visFootnote: "Покупець бачить товар, лише коли виконано всі умови.",
    visOk: "виконано",
    visFail: "не виконано",
    visUnknown: "не вдалося перевірити",
    stock: "Склад",
    stockSellable: "Можна продати",
    stockReserved: "У резерві",
    stockPhysical: "Фізично на складі",
    stockOut: "Немає в наявності — на сайті «Немає в наявності»",
    seo: "Як у пошуку Google",
    seoOverridden: "перевизначено",
    seoAuto: "автоматично з назви",
    group: "Група",
    groupCount: (n: number) =>
      `Група · ${countLabel(n, ["варіант", "варіанти", "варіантів"])}`,
    groupOpen: "Відкрити групу →",
    groupThis: "цей",
    groupThisHidden: "цей · прихований",
    groupHidden: "прихований",
    groupNone: "Окремий товар, не входить у групу варіантів.",
    history: "Історія змін",
    historyAll: "Уся історія →",
    historyEmpty: "Змін ще не записано.",
    historyError: "Не вдалося завантажити історію.",
    notFound: "Товар не знайдено",
    notFoundHint:
      "Його могли видалити або змінити адресу. Знайдіть товар у списку за назвою чи артикулом.",
    loadError: "Не вдалося завантажити товар",
    loadErrorHint:
      "Сервер не відповів. Перевірте з'єднання й спробуйте ще раз.",
    retry: "Спробувати ще раз",
    toList: "До списку товарів",
  },

  // TASK-692 — /analytics (план 188, макет Д-н2 «Analytics»). Один період на всі
  // п'ять звітів; кожне число — з порівнянням із попереднім таким самим
  // відрізком; доба — київська.
  analytics: {
    metaTitle: "Звіти — Адмін",
    heading: "Звіти",
    intro:
      "Скільки продали й заробили, що купують і хто приходить. Усі звіти — за одним періодом, кожне число — з порівнянням із попереднім таким самим відрізком.",
    forbidden: "У вас немає доступу до звітів.",
    forbiddenHint:
      "Попросіть власника видати вам право «Дашборд і показники» — він робить це в розділі «Співробітники» → ваша картка → вкладка «Права».",

    // Рядок періоду.
    periodAria: "Період звітів",
    preset7d: "7 днів",
    preset30d: "30 днів",
    preset90d: "90 днів",
    presetThisMonth: "Цей місяць",
    presetLastMonth: "Минулий місяць",
    presetCustom: "Довільно…",
    rangeDays: (days: number) => countLabel(days, ["день", "дні", "днів"]),
    comparedWith: (range: string) =>
      `порівнюємо з ${range} · доба — за київським часом`,
    kyivDay: "Доба — за київським часом",

    // «Довільно…» — діапазон.
    customTitle: "Довільний період",
    customFrom: "З",
    customTo: "По",
    customCompare: (days: number, range: string) =>
      `Порівняємо з ${countLabel(days, ["днем", "днями", "днями"])} перед ним: ${range}.`,
    customShare:
      "Посилання на звіт з цим періодом можна переслати — він зберігається в адресі.",
    customCancel: "Скасувати",
    customApply: "Показати",
    rangeErrorMissing: "Вкажіть обидві дати.",
    rangeErrorOrder: "Дата «З» пізніша за дату «По».",
    rangeErrorFuture: "Період не може закінчуватися пізніше за сьогодні.",
    rangeErrorTooLong: "Найдовший період — 366 днів.",

    // Зміна до попереднього відрізка.
    deltaPercent: (value: string) => `${value}%`,
    deltaPoints: (value: string) => `${value} п. п.`,
    deltaUp: (value: string) => `зростання на ${value} до попереднього періоду`,
    deltaDown: (value: string) => `спад на ${value} до попереднього періоду`,
    deltaFlat: "без змін до попереднього періоду",
    deltaNone: "у попередньому періоді — нуль, порівнювати нема з чим",
    was: (value: string) => `було ${value}`,

    // Крок 2: п'ять звітів. Спільні стани.
    reportError: "Не вдалося завантажити звіт.",
    revenueLocked:
      "Суми в гривнях не показуються: для них потрібне право «Виторг і фінансові показники». Решта звітів — у штуках і відсотках.",
    thousands: (value: string) => `${value} тис.`,

    // «Продажі».
    salesTitle: "Продажі",
    salesTile: "Продажі",
    refundsTile: "Повернення",
    netTile: "Чистий",
    ordersTile: "Замовлень",
    aovTile: "Середній чек",
    salesLegendNet: "Чистий за день",
    salesLegendNegative: "Нижче нуля — повернули більше, ніж продали",
    salesChartSummary: (days: string, min: string, max: string) =>
      `Чистий виторг по днях, ${days}: найменший за день ${min}, найбільший ${max}.`,
    salesEmptyTitle: "За цей період оплачених замовлень немає",
    salesEmptyText:
      "Нулі — це справжні нулі, а не помилка: дані за ці дні є, просто продажів не було.",
    salesFootnote:
      "Продажі — за датою замовлення (оплачені, включно з тими, що потім повернули). Повернення — за датою, коли гроші пішли назад. Тому повернення у вересні за покупку з серпня зменшує вересень, а серпень лишається таким, яким ви його вже бачили. Середній чек = чистий ÷ замовлення.",

    // «Категорії й бренди».
    catalogueTitle: "Категорії й бренди",
    catalogueBasis:
      "За нинішньою структурою каталогу: товар, який перенесли в іншу категорію, рахується там, де він зараз.",
    tabCategories: "Категорії",
    tabBrands: "Бренди",
    colCategory: "Категорія",
    colBrand: "Бренд",
    colUnits: "Продано, шт",
    colOrders: "Замовлень",
    colRevenue: "Виторг",
    directRow: (name: string) => `Прямо в «${name}», без підкатегорії`,
    childrenLoading: "Завантажуємо підкатегорії…",
    childrenError: "Не вдалося завантажити підкатегорії.",
    noBrand: "Без бренду",
    nothingSold: "За період нічого не продано",
    grossNote:
      "Виторг тут — сума рядків замовлень до знижок на замовлення й доставки, тому разом він не дорівнює «Продажам».",

    // «Лідери й аутсайдери».
    productsTitle: "Лідери й аутсайдери",
    leadersByRevenue: "Топ-5 за виторгом",
    leadersByUnits: "Топ-5 за кількістю",
    pieces: (count: string) => `${count} шт`,
    outsidersTitle: (total: number) =>
      `Без жодного продажу за період · ${countLabel(total, ["товар", "товари", "товарів"])}`,
    outsiderSince: (month: string) => `з ${month}`,
    outsidersHint:
      "Лише показані на сайті товари; найдовше без продажів — угорі.",
    outsidersShowAll: (total: number) => `Показати всі ${total}`,
    outsidersCapped: (shown: number, total: number) =>
      `Показано перші ${shown} із ${total}`,
    outsidersNone: "Кожен показаний товар мав продажі за період",

    // «Конверсія кошик → покупка».
    funnelTitle: "Конверсія кошик → покупка",
    funnelSubtitle:
      "Рахує Umami за діями відвідувачів на сайті — з нашими замовленнями ці числа не змішуються.",
    funnelOffTitle: "Аналітику відвідувань не підключено",
    funnelOffText:
      "Без Umami конверсію порахувати нема з чого — тому тут не «0%», а цей рядок. Підключає розробник: крок «Аналітика» в посібнику з розгортання.",
    funnelDownTitle: (time: string) => `Umami не відповів о ${time}`,
    funnelDownText:
      "Дані є, але зараз їх не вдалося отримати. Інші звіти від цього не залежать.",
    funnelRetry: "Спробувати ще раз",
    funnelConversion: "Конверсія",
    funnelWas: (value: string) =>
      `було ${value} · купили з тих, хто додав у кошик`,
    stepAddToCart: "Додали в кошик",
    stepBeginCheckout: "Почали оформлення",
    stepPurchase: "Купили",
    toCheckout: (rate: string, previous: string) =>
      `${rate} дійшли до оформлення · було ${previous}`,
    toPurchase: (rate: string, previous: string) =>
      `${rate} купили · було ${previous}`,
    biggestLoss: " — найбільше губимо тут",
    funnelEventsNote: "Кількість подій, не людей.",

    // «Реєстрації».
    registrationsTitle: "Реєстрації",
    registrationsNew: "Нових акаунтів",
    registrationsFromGuest: "З них раніше купували як гості",
    registrationsChartSummary: (days: string, total: number, max: number) =>
      `Нові акаунти по днях, ${days}: усього ${total}, найбільше за день — ${max}.`,

    // Крок 3 (TASK-691): CSV — рівно те, що на екрані.
    csvButton: "CSV",
    csvAria: (title: string) => `Завантажити CSV: ${title}`,
    csvError: "Не вдалося сформувати CSV. Спробуйте ще раз.",
    csvMetric: "Показник",
    csvCurrent: "Поточний",
    csvPrevious: "Попередній",
    csvChange: "Зміна, %",
    csvDate: "Дата",
    csvParent: "Батьківська категорія",
    csvLeaders: "Лідери",
    csvRank: "Місце",
    csvProduct: "Товар",
    csvUnits: "Шт",
    csvOutsiders: "Без продажів",
    csvStock: "Залишок, шт",
    csvAdded: "Додано",
    csvOutsidersTotal: "Усього без продажів",
    csvStep: "Крок",
    csvTransitions: "Переходи",
    csvFrom: "Від",
    csvTo: "До",
    csvShare: "Частка, %",
    csvShareWas: "Була, %",
    csvConversionCurrent: "Поточна, %",
    csvConversionPrevious: "Попередня, %",
    csvRegistrationsDay: "Реєстрацій",

    // TASK-2395: «Рух коштів» — з журналів оплат замовлень. Лише з правами
    // `analytics:revenue` і `payments:read`.
    moneyFlowTitle: "Рух коштів",
    moneyFlowSubtitle:
      "За днем, коли гроші надійшли чи пішли назад, — із журналів оплат замовлень.",
    moneyFlowInTile: "Надійшло",
    moneyFlowOutTile: "Повернуто",
    moneyFlowNetTile: "Рух нетто",
    moneyFlowRequested: (amount: string) =>
      `з них очікує підтвердження LiqPay: ${amount}`,
    moneyFlowKindsAria: "Рух коштів за способами",
    moneyFlowColKind: "Спосіб",
    moneyFlowColGross: "Сума",
    moneyFlowColReversed: "Сторно",
    moneyFlowColNet: "Нетто",
    moneyFlowColCount: "Записів",
    moneyFlowGroupIn: "Надходження",
    moneyFlowGroupOut: "Повернення",
    moneyFlowRowLinkAria: (kind: string) => `${kind}: записи за період`,
    moneyFlowEmpty: "За період руху коштів не було",
    moneyFlowNowTitle: "Станом на зараз",
    moneyFlowNowHint: "Не залежить від вибраного періоду.",
    moneyFlowDebt: "Борг покупців",
    moneyFlowOwed: "Винні покупцям",
    moneyFlowBalance: (orders: number, amount: string) =>
      `${countLabel(orders, ["замовлення", "замовлення", "замовлень"])} · ${amount}`,
    moneyFlowAllEntries: "Усі записи",
    moneyFlowFootnote:
      "Сторно віднімається в день, коли його провели, тож минулий період не змінюється. Повернення через LiqPay, які ще чекають підтвердження, уже враховано в сумах.",
    moneyFlowForbidden: "У вас немає доступу до руху коштів.",
    moneyFlowForbiddenHint:
      "Потрібні права «Виторг і фінансові показники» та «Бачити платежі» — власник видає їх у розділі «Співробітники» → ваша картка → вкладка «Права».",
    csvDirection: "Напрям",
    csvRequestedRow: "З них очікує підтвердження LiqPay",

    // Реєстр записів `/analytics/money-flow`.
    moneyFlowEntriesMetaTitle: "Рух коштів — записи — Адмін",
    moneyFlowEntriesHeading: "Рух коштів: записи",
    moneyFlowEntriesIntro:
      "Кожне надходження й повернення за період — за днем, коли гроші рухалися.",
    moneyFlowBack: "← До звітів",
    moneyFlowKindFilter: "Спосіб",
    moneyFlowKindAll: "Усі способи",
    moneyFlowColDate: "Дата руху",
    moneyFlowColOrder: "Замовлення",
    moneyFlowColIn: "Надійшло",
    moneyFlowColOut: "Повернуто",
    moneyFlowColActor: "Автор",
    moneyFlowColReason: "Причина",
    moneyFlowColCreated: "Внесено",
    moneyFlowColAmount: "Сума",
    moneyFlowColState: "Стан",
    moneyFlowOrderAria: (number: string) => `Замовлення #${number}`,
    moneyFlowMarkReversal: "Сторно",
    moneyFlowMarkRequested: "Очікує LiqPay",
    moneyFlowMarkRequestedFull: "Очікує підтвердження LiqPay",
    moneyFlowMarkCreated: (day: string) => `Внесено ${day}`,
    moneyFlowMarkLegacy: "Перенесено з обліку до R2",
    moneyFlowEntriesEmpty: "За період записів немає",
    moneyFlowEntriesEmptyKind: "За період записів цього способу немає",
    moneyFlowEntriesError: "Не вдалося завантажити записи.",
  },

  // Налаштування доставки `/settings/delivery` (план 184 U, TASK-644; макет
  // Д-н2 SettingsDelivery ДН-1.1…1.10). Апостроф — `ʼ` (U+02BC), як скрізь в
  // адмінці.
  deliverySettings: {
    metaTitle: "Доставка — Адмін",
    heading: "Доставка",
    subheading:
      "Які способи доставки бачить покупець на чекауті і скільки вони коштують.",
    loadError: "Не вдалося завантажити налаштування доставки.",
    noAccessTitle: "Немає доступу до налаштувань доставки",
    noAccessHint:
      "Розділ відкривається з правом «Доставка» (settings:delivery). Попросіть власника додати його у ваших правах у розділі «Співробітники».",
    toastUpdated: "Налаштування доставки збережено",
    toastUpdateFailed: "Не вдалося зберегти налаштування доставки",
    loadingAria: "Завантажуємо налаштування доставки",
  },

  deliverySettingsForm: {
    statusOn: "Увімкнено",
    statusOff: "Вимкнено",
    // ── Нова Пошта ────────────────────────────────────────────────────────────
    npTitle: "Нова Пошта",
    npDescription:
      "У відділення або поштомат. Вартість рахує Нова Пошта за своїм тарифом — покупець бачить її на чекауті.",
    senderCity: "Місто відправки",
    senderCityHint: "Звідки їдуть посилки — від нього рахується вартість.",
    senderCityPlaceholder: "Почніть вводити назву міста",
    senderWarehouse: "Відділення відправки",
    senderWarehouseHint: "Необовʼязково — для точнішої ціни.",
    senderWarehousePlaceholder: "Номер або адреса відділення",
    senderWarehouseNeedsCity: "Спершу оберіть місто відправки.",
    senderWarehousePicked: "Відділення вибрано з довідника Нової Пошти.",
    npSearching: "Шукаємо…",
    npEmpty: "Нічого не знайдено",
    npUnavailable:
      "Довідник Нової Пошти зараз не відповідає — вибрати місто чи відділення не вийде. Решту налаштувань можна зберегти.",
    defaultWeight: "Вага посилки за замовчуванням",
    weightUnit: "кг",
    defaultWeightHint: "Коли вага товару невідома — для розрахунку вартості.",
    // ── Самовивіз ─────────────────────────────────────────────────────────────
    pickupTitle: "Самовивіз з магазину",
    pickupDescription:
      "Покупець забирає сам із вибраної точки. Безкоштовно, ТТН не потрібна.",
    pickupNoActive:
      "Немає жодної активної точки — на чекауті самовивозу не буде, доки ви не ввімкнете хоча б одну.",
    // ── Курʼєр ────────────────────────────────────────────────────────────────
    courierTitle: "Курʼєр по місту",
    courierDescription:
      "Курʼєр привозить на адресу покупця в одному місті. Фіксована ціна.",
    courierCity: "Місто",
    courierCityPlaceholder: "Напр., Київ",
    // Відмінювання міста не робимо (рішення 2026-10-06): «Курʼєр · Київ».
    courierCityHint: (title: string) => `Покупець побачить «${title}».`,
    courierNamed: (city: string) => `Курʼєр · ${city}`,
    courierPrice: "Вартість",
    courierFreeFrom: "Безкоштовно від",
    courierFreeFromHint: "Сума товарів у кошику. Порожньо — порога немає.",
    currency: "₴",
    courierNoteLead: "Поріг безкоштовної доставки діє ",
    courierNoteStrong: "лише для курʼєра",
    courierNoteTail:
      ": доставку Новою Поштою покупець оплачує перевізнику, а самовивіз і так безкоштовний. Адресу в іншому місті система не відхиляє — перевірте її, коли підтверджуєте замовлення.",
    // ── Інша доставка ─────────────────────────────────────────────────────────
    otherTitle: "Інша доставка",
    otherDescription:
      "Покупець описує, як йому зручно, а вартість доставки уточнює оператор під час дзвінка.",
    otherNote:
      "Оплата — лише при отриманні: онлайн-оплату й розстрочку для цього способу вимкнено автоматично, бо суму доставки ще ніхто не порахував. У листі покупець побачить «Вартість доставки уточнить оператор», а не «0 грн».",
    // ── Прев'ю «Так побачить покупець на чекауті» ─────────────────────────────
    previewHeading: "Так побачить покупець на чекауті",
    previewListAria: "Способи доставки на чекауті",
    // Рішення власника 2026-10-06: не «від 70 ₴ · 1–2 дні».
    previewNp: "За тарифом Нової Пошти",
    previewPickup: (points: number) =>
      `Безкоштовно · ${countLabel(points, ["точка", "точки", "точок"])}`,
    previewFree: "Безкоштовно",
    previewCourierThreshold: (price: string, from: string) =>
      `${price} · безкоштовно від ${from}`,
    previewCourierNoPrice: "вартість не вказано",
    previewOther: "Вартість уточнить оператор · лише оплата при отриманні",
    previewEmpty: "Покупець не побачить жодного способу.",
    previewHintNone: "Увімкніть хоча б один спосіб.",
    previewHintOne:
      "Коли спосіб один, картки вибору на чекауті немає — покупець одразу заповнює поля.",
    previewHintMany:
      "Порядок — як тут. Перший спосіб вибрано за замовчуванням.",
    // ── ДН-1.8: усе вимкнено ──────────────────────────────────────────────────
    allOffTitle: "Жоден спосіб доставки не ввімкнено.",
    allOffBody:
      "Покупці не зможуть оформити замовлення. Увімкніть хоча б один — до того «Зберегти» недоступне.",
    // «Незбережені зміни: 4 способи доставки» — коли змінено всі картки.
    dirtyAll: (count: number) =>
      countLabel(count, [
        "спосіб доставки",
        "способи доставки",
        "способів доставки",
      ]),
    submit: "Зберегти",
    errors: {
      senderCityPick: "Оберіть місто зі списку Нової Пошти.",
      senderWarehousePick: "Оберіть відділення зі списку або очистіть поле.",
      weightInvalid:
        "Вкажіть вагу від 0,1 до 30 кг (до трьох знаків після коми).",
      courierCityRequired: "Вкажіть місто, де працює курʼєр.",
      priceRequired: "Вкажіть вартість доставки.",
      moneyInvalid: "Сума від 0 до 100 000 ₴, до двох знаків після коми.",
    },
  },

  // Точки самовивозу в картці «Самовивіз з магазину» на `/settings/delivery`
  // (план 184 U, TASK-645; макет Д-н2 SettingsDelivery ДН-1.1…1.3, 1.6).
  pickupPoints: {
    gridLabel: "Точки самовивозу",
    colOrder: "Порядок",
    colPoint: "Точка",
    colHours: "Години й телефон",
    colOrders: "Замовлень",
    colCheckout: "На чекауті",
    colActions: "Дії",
    location: (city: string, address: string) => `${city}, ${address}`,
    noPhone: "без телефону",
    noHours: "години не вказано",
    statusActive: "Показується",
    statusInactive: "Неактивна",
    add: "Додати точку",
    hint: "Перетягніть рядок, щоб змінити порядок на чекауті. Точку, що більше не працює, деактивуйте — старі замовлення збережуть її назву й адресу.",
    loadError: "Не вдалося завантажити точки самовивозу.",
    rowActionsAria: (name: string) => `Дії з точкою «${name}»`,
    edit: "Редагувати",
    deactivate: "Деактивувати",
    activate: "Активувати",
    ordersLink: (count: number) => `Замовлення з цією точкою (${count})`,
    deleteItem: "Видалити…",
    // ── ДН-1.6 ────────────────────────────────────────────────────────────────
    deleteTitle: (name: string) => `Видалити точку «${name}»?`,
    deleteOrders: (count: number) =>
      count === 0
        ? "Замовлень на неї немає."
        : `На неї ${pluralUk(count, ["посилається", "посилаються", "посилаються"])} ${countLabel(count, ["замовлення", "замовлення", "замовлень"])}. ${pluralUk(count, ["Воно збереже", "Вони збережуть", "Вони збережуть"])} назву й адресу, якими точка була в момент замовлення, але посилання на точку зникне назавжди.`,
    deleteAdvice:
      "Якщо точка просто більше не працює — деактивуйте її: вона зникне з чекауту, а історія лишиться цілою.",
    deleteInstead: "Деактивувати замість цього",
    deleteAction: "Видалити",
    toastActivated: "Точку активовано — вона знову на чекауті",
    toastDeactivated: "Точку деактивовано — на чекауті її більше немає",
    toastStatusFailed: "Не вдалося змінити стан точки",
    toastDeleted: "Точку видалено",
    toastDeleteFailed: "Не вдалося видалити точку",
    // TASK-1979: the point's map link in the list.
    mapLink: "Відкрити на карті ↗",
    mapLinkAria: (name: string) => `Відкрити «${name}» на карті (нова вкладка)`,
    // TASK-2537: «Увімкнути» / «Вимкнути» refused as stale (409 STALE_WRITE).
    toastStatusStale: "Точку щойно змінив інший співробітник — список оновлено",
  },

  // Діалог точки самовивозу (TASK-645; макет ДН-1.4 / ДН-1.5).
  pickupPointForm: {
    createTitle: "Додати точку самовивозу",
    editTitle: "Редагувати точку самовивозу",
    description:
      "Покупець побачить назву, адресу й години на чекауті та в листі-підтвердженні.",
    name: "Назва",
    nameHint:
      "Як покупець упізнає точку: «Магазин на Оболоні», а не «Точка 2».",
    city: "Місто",
    phone: "Телефон",
    address: "Адреса",
    workingHours: "Години роботи",
    workingHoursHint:
      "Пишіть так, як має прочитати покупець: «Пн–Сб 10:00–20:00, Нд 11:00–18:00».",
    mapUrl: "Посилання на карту",
    mapUrlPlaceholder: "https://maps.app.goo.gl/…",
    mapUrlHint: "Покупець відкриє його з листа.",
    isActive: "Активна — показувати на чекауті",
    snapshotHint:
      "Зміни не торкаються вже оформлених замовлень: у них лишаються назва й адреса на момент замовлення.",
    submit: "Зберегти",
    toastCreated: "Точку самовивозу додано",
    toastUpdated: "Точку самовивозу збережено",
    toastSaveFailed: "Не вдалося зберегти точку самовивозу",
    errors: {
      nameRequired: "Вкажіть назву точки.",
      cityRequired: "Вкажіть місто.",
      addressRequired: "Вкажіть адресу.",
      tooLong: (max: number) => `Не довше ${max} символів.`,
      mapUrlInvalid:
        "Вставте посилання, що починається з http:// або https://.",
    },
  },

  // Сповіщення магазину в Telegram `/settings/notifications` (план 187 U,
  // TASK-676; макет Д-н2 SettingsNotifications ДН-7.1…7.12). Канал, який не
  // працює, мусить це казати (обмеження плану 187), тож стан бота — словами.
  notificationSettings: {
    metaTitle: "Сповіщення — Адмін",
    heading: "Сповіщення",
    subheading:
      "Куди магазин повідомляє вас про нові замовлення, звернення й заявки на повернення — щоб не треба було весь час тримати адмінку відкритою.",
    loadError: "Не вдалося завантажити налаштування сповіщень.",
    loadingAria: "Завантажуємо налаштування сповіщень",
    noAccessTitle: "Немає доступу до сповіщень",
    noAccessHint:
      "Розділ відкривається з правом «Сповіщення» (settings:notifications): у ньому видно, які чати отримують кожне замовлення. Попросіть власника додати право в розділі «Співробітники».",
    // ── Картка бота (ДН-7.1 / 7.10 / 7.11) ────────────────────────────────────
    botTitle: "Telegram-бот магазину",
    stateOk: "Працює",
    stateFailed: "Не відповідає",
    stateUnconfigured: "Не налаштований",
    checkedToday: (time: string) => `сьогодні о ${time}`,
    checkedOn: (date: string, time: string) => `${date} о ${time}`,
    okTitle: (bot: string) => `Бот @${bot} готовий надсилати`,
    // Не «коли сервер запускався»: `failed` перевіряється знову через 5 хвилин,
    // тож `ok` може бути й з повторної перевірки.
    okText: (when: string) => `Останню перевірку пройдено ${when}.`,
    // Фонове оновлення впало, а на екрані лишились попередні дані.
    staleNotice: (failedAt: string, shownAt: string) =>
      `Не вдалося оновити стан о ${failedAt} — показано дані на ${shownAt}. Оновіть сторінку, щоб побачити поточний стан.`,
    failedTitle: "Бот не відповідає — сповіщення не надходять",
    // `when` — null, коли перевірка ще не відповіла жодного разу.
    failedText: (when: string | null) =>
      `${when ? `Перевірка ${when} не вдалася.` : "Перевірка не вдалася."} Це виправляє розробник на сервері; тут нічого натискати не треба. Передайте йому текст нижче.`,
    failedReasonLabel: "Що відповів Telegram",
    unconfiguredTitle: "Бота ще не налаштовано",
    unconfiguredText:
      "На сервері не задано токен бота, тож підключити чати поки не можна. Це налаштовує розробник — крок «Сповіщення» в посібнику з розгортання.",
    // ── Чати (ДН-7.1 / 7.9) ───────────────────────────────────────────────────
    chatsTitle: "Куди надходять сповіщення",
    chatsCount: (count: number) => countLabel(count, ["чат", "чати", "чатів"]),
    kindPrivate: "Особистий чат",
    kindGroup: "Група",
    // Без роду дієслова: API не знає, хто підключив — він чи вона. Порядок
    // макета («хто, дата») збережено безособовою формою.
    chatMeta: (kind: string, date: string, who: string | null) =>
      who
        ? `${kind} · підключено: ${who}, ${date}`
        : `${kind} · підключено ${date}`,
    disconnect: "Відключити",
    disconnectAria: (label: string) => `Відключити «${label}»`,
    emptyTitle: "Жоден чат не підключено",
    emptyText:
      "Про нове замовлення ви дізнаєтесь, лише відкривши адмінку. Підключіть свій Telegram або робочу групу — це дві хвилини.",
    connect: "Підключити Telegram",
    sendTest: "Надіслати тестове",
    lockedHint:
      "Поки бот не працює, підключати чати й надсилати тестове немає сенсу — кнопки вимкнено.",
    // ── «Надіслати тестове» (ДН-7.7) ──────────────────────────────────────────
    testDelivered: "Доставлено",
    testFailed: (reason: string) => `Не доставлено: ${reason}`,
    testRevoked: (reason: string) =>
      `Не доставлено: ${reason} — чат відключено`,
    testUnknownReason: "Telegram не пояснив причину",
    testSummary: (delivered: number, total: number) =>
      `Тестове надіслано в ${delivered} ${pluralUk(delivered, ["чат", "чати", "чатів"])} із ${total}`,
    testAt: (time: string) => `Тест о ${time}`,
    testAllDeliveredHint: "Перевірте, що повідомлення прийшло в кожен чат.",
    testFailedGroupHint: (label: string, reason: string) =>
      `«${label}»: Telegram відповів «${reason}». Додайте бота в групу знову або відключіть цей чат — інакше туди нічого не дійде.`,
    testFailedPrivateHint: (label: string, reason: string) =>
      `«${label}»: Telegram відповів «${reason}». Попросіть власника чату знову натиснути «Старт» у боті або відключіть цей чат — інакше туди нічого не дійде.`,
    testRevokedHint: (label: string, reason: string) =>
      `«${label}»: Telegram відповів «${reason}», тож чат відключено. Щоб сповіщення знову туди надходили, підключіть його заново.`,
    toastTestFailed: "Не вдалося надіслати тестове",
    toastTestConflict:
      "Тестове не надіслано: бот не відповідає або жоден чат не підключено.",
    // ── «Відключити» (ДН-7.8) ─────────────────────────────────────────────────
    disconnectTitle: (label: string) => `Відключити «${label}»?`,
    disconnectGroupText: "Сповіщення в цю групу перестануть надходити одразу.",
    disconnectPrivateText: "Сповіщення в цей чат перестануть надходити одразу.",
    // Той, хто лишається: людина — без лапок і «у свій Telegram» (як у
    // ДН-7.8), група — назва в лапках.
    disconnectOthersOne: (label: string, isGroup: boolean) =>
      isGroup
        ? `Група «${label}» і далі отримуватиме їх.`
        : `${label} і далі отримуватиме їх у свій Telegram.`,
    disconnectOthersMany: (count: number) =>
      `Інші ${countLabel(count, ["чат", "чати", "чатів"])} і далі отримуватимуть їх.`,
    disconnectLast:
      "Інших чатів немає — про нові замовлення ви дізнаватиметесь лише з адмінки.",
    disconnectAgainGroup: "Підключити групу знову можна будь-коли.",
    disconnectAgainPrivate: "Підключити чат знову можна будь-коли.",
    toastDisconnected: (label: string) => `«${label}» відключено`,
    toastDisconnectFailed: "Не вдалося відключити чат",
    // ── Діалог «Підключити Telegram» (ДН-7.3…7.6) ─────────────────────────────
    dialogTitle: "Підключити Telegram",
    dialogDescription: "Куди надсилати сповіщення магазину?",
    tabPrivate: "Мій Telegram",
    tabGroup: "Робоча група",
    privateStep1: "Відскануйте код камерою телефона або натисніть кнопку.",
    privateStep2: (bot: string) =>
      `У Telegram відкриється чат із ботом @${bot} — натисніть «Старт».`,
    privateStep3: "Бот напише, що підключився. Готово.",
    groupStep1: "Відскануйте код телефоном або натисніть кнопку.",
    groupStep2:
      "Telegram запропонує вибрати групу — виберіть робочу групу магазину й додайте бота.",
    groupStep3:
      "Бот напише в групу, що підключився. Сповіщення бачитимуть усі її учасники.",
    openPrivate: "Відкрити Telegram",
    openGroup: "Додати бота в групу",
    opensInNewTab: "(відкриється в новій вкладці)",
    qrLabel: "QR-код посилання для Telegram",
    expiry: (time: string) =>
      `Посилання одноразове й діє до ${time} — 15 хвилин`,
    linkLoading: "Створюємо посилання…",
    waiting:
      "Чекаємо на «Старт» у Telegram… Вікно можна не закривати — щойно чат підключиться, ви побачите це тут.",
    waitingPollFailing:
      "Не вдається перевірити, чи чат підключився, — пробуємо ще раз кожні кілька секунд. Якщо «Старт» уже натиснуто, зачекайте або закрийте вікно й оновіть сторінку.",
    waitingBotDown:
      "Бот перестав відповідати — підключення зараз не спрацює. Закрийте вікно: стан бота видно на сторінці.",
    linkConflict:
      "Бот зараз не відповідає, тож посилання не створено. Закрийте вікно — стан бота на сторінці оновиться.",
    linkError: "Не вдалося створити посилання.",
    doneTitle: (label: string, kind: string) =>
      `Підключено: ${label} (${kind})`,
    doneKindPrivate: "особистий чат",
    doneKindGroup: "група",
    doneText:
      "Бот уже надіслав туди підтвердження. Перевірте, що воно прийшло, — або натисніть «Надіслати тестове».",
    done: "Готово",
    // ── «Що приходить» — тексти з telegram/templates API (187A) ───────────────
    eventsTitle: "Що приходить",
    eventsHint:
      "Лише ці три події: на них чекає людина, і іншого сигналу немає. Поштою магазину нічого не дублюємо. Покупці отримують свої листи як і раніше.",
    previewAria: (event: string) => `Приклад повідомлення: ${event}`,
    previewOpen: "Відкрити в адмінці",
    eventOrder: "Нове замовлення",
    eventOrderHint:
      "Онлайн-оплата — коли гроші надійшли, а не коли покупець натиснув «Оформити».",
    previewOrderTitle: "Нове замовлення #10045",
    previewOrderSum: (sum: string) => `Сума: ${sum} · 2 шт.`,
    previewOrderDelivery: "Оплата: післяплата · Доставка: Нова Пошта",
    previewOrderBuyer: "Покупець: Олена Коваль · Київ",
    eventMessage: "Нове звернення",
    previewMessageTitle: "Нове повідомлення",
    previewMessageFrom: "від Андрій",
    previewMessageSubject: "Тема: Замовлення · Замовлення: #10046",
    previewMessageText: "«Чи можна забрати сьогодні після 19:00?»",
    eventReturn: "Заявка на повернення",
    previewReturnTitle: "Заявка на повернення",
    previewReturnOrder: "до замовлення #10047",
  },

  // --- Homepage blocks — names and positions (plan 186, TASK-664) -------------
  // Shared by every screen that says WHERE on the homepage something stands: the
  // carousel list and form today, the «Головна» screen (TASK-662) next.
  homeBlocks: {
    // Singleton blocks have no title of their own.
    hero: "Головний слайдер",
    trust: "Переваги магазину",
    categoryNav: "Категорії",
    promoBanner: "Промо-банер",
    recentlyViewed: "Ви переглядали",
    newsletter: "Підписка на розсилку",
    // A CAROUSEL block whose carousel was deleted; a TABS block without a title.
    carouselDeleted: "Карусель видалено",
    untitledTabs: "Вкладки",
    asBlock: (title: string) => `Блок «${title}»`,
    asTab: (block: string) => `Вкладка в «${block}»`,
    blockPosition: (n: number) => `блок ${n}`,
    tabPosition: (tab: number, tabs: number, n: number) =>
      `вкладка ${tab} з ${tabs} · блок ${n}`,
    // A placement whose block is not live.
    blockDraft: "блок сховано",
    blockScheduled: "блок заплановано",
  },

  // --- «Додати на головну» from the carousel list (plan 186, TASK-664, ДН-4.12)
  carouselToHome: {
    title: (title: string) => `Додати «${title}» на головну`,
    description: "Як показати карусель покупцям?",
    modeLabel: "Як показати",
    asBlock: "Окремим рядком",
    asBlockHint: (title: string) => `Новий блок «${title}»`,
    asTab: "Вкладкою в блоці",
    asTabHint: (blocks: string) => `${blocks} — останньою вкладкою`,
    asTabNone: "На головній немає блоку з вкладками, куди можна додати ще одну",
    positionLabel: "Куди поставити",
    positionFirst: "На самий верх",
    positionAfter: (label: string) => `Після «${label}»`,
    tabBlockLabel: "У який блок",
    hint: "Порядок завжди можна змінити на «Головна».",
    notPublished:
      "Карусель ще не опублікована: місце на головній за нею закріпиться, але покупці побачать її, щойно ви її опублікуєте.",
    loading: "Завантажуємо блоки головної…",
    loadError: "Не вдалося завантажити блоки головної. Спробуйте ще раз.",
    cancel: "Скасувати",
    submit: "Додати на головну",
    toastAdded: (title: string) => `«${title}» тепер на головній`,
    toastFailed: "Не вдалося додати карусель на головну",
    // TASK-1906: the tab append refused as stale (409 STALE_WRITE).
    staleBlock: "Блок щойно змінили — вкладки оновлено, спробуйте ще раз.",
  },

  // --- Перегляд без права редагувати (plan 186, TASK-667, ReadOnlyTemplate РО-1…РО-5)
  // The same [id]/edit page for a session without the section's `:write`:
  // values as text, «Не задано» with its consequence, one line saying why and
  // whom to ask. The primitive is `shared/ui/read-only-view`.
  readOnlyView: {
    notSet: "Не задано",
    notSetWith: (consequence: string) => `Не задано — ${consequence}`,
    opensInNewTab: "(відкриється в новій вкладці)",
    // What an empty field means on the site — after «Не задано — ».
    seoTitleFromName: "у Google буде назва",
    seoDescriptionFromText: "Google візьме короткий опис або початок тексту",
    ogImageDefault: "посилання покажуть картинку сторінки або магазину",
    brandLogoEmpty: "у списку буде сірий квадрат із першими літерами назви",
    discountAnySum: "будь-яка сума",
    discountNoLimit: "без ліміту",
    discountNoBound: "без обмеження",
    discountOn: "Увімкнено — код застосовується в кошику",
    discountOff: "Вимкнено — код не застосовується",
    discountOnPromo: "Показується на сторінці «Акції»",
    discountNotOnPromo: "Не показується на «Акціях»",
    blogReadingEmpty: "на сайті час читання не показується",
    blogFeaturedOn: "Так — великим блоком угорі сторінки «Блог»",
    blogFeaturedOff: "Ні",
    blogListedOn: "Показується у списках",
    bannerNoButton: "кнопки на банері немає",
    bannerNoEnd: "банер лишається, доки його не знімуть вручну",
    // One line per section: why nothing here can be changed, and whom to ask.
    // The right is named as «Співробітники» shows it (the API catalogue label).
    notices: {
      categories:
        "Ви можете переглядати, але не змінювати. Змінювати категорії — право «Категорії»; його дає власник у розділі «Співробітники».",
      brands:
        "Ви можете переглядати, але не змінювати. Змінювати бренди — право «Бренди»; його дає власник у розділі «Співробітники».",
      devices:
        "Ви можете переглядати, але не змінювати. Змінювати пристрої — право «Пристрої та сумісність»; його дає власник у розділі «Співробітники».",
      addons:
        "Ви можете переглядати, але не змінювати. Змінювати послуги — право «Додаткові послуги»; його дає власник у розділі «Співробітники».",
      discounts:
        "Ви можете переглядати, але не змінювати. Змінювати промокоди — право «Промокоди та знижки»; його дає власник у розділі «Співробітники».",
      pages:
        "Ви можете переглядати, але не змінювати. Змінювати сторінки — право «Сторінки»; його дає власник у розділі «Співробітники».",
      blog: "Ви можете переглядати, але не змінювати. Змінювати статті — право «Блог»; його дає власник у розділі «Співробітники».",
      banners:
        "Ви можете переглядати, але не змінювати. Змінювати банери — право «Банери»; його дає власник у розділі «Співробітники».",
      carousels:
        "Ви можете переглядати, але не змінювати. Змінювати каруселі — право «Каруселі головної»; його дає власник у розділі «Співробітники».",
      faq: "Ви можете переглядати, але не змінювати. Змінювати запитання — право «FAQ»; його дає власник у розділі «Співробітники».",
      // TASK-662 (ReadOnlyTemplate РО-4): /home is a list, not a form — the
      // line names what is missing, so the absent controls do not look broken.
      home: "Ви можете переглядати, але не змінювати: без «Додати блок», перетягування й перемикачів. Змінювати головну — право «Головна: блоки та їх порядок»; його дає власник у розділі «Співробітники».",
    },
  },

  // --- «Головна» — the homepage blocks screen (plan 186, TASK-662, ДН-4.1…4.10)
  // Which blocks stand on the homepage and in what order. The blocks' content is
  // edited in «Банери» and «Каруселі»; this screen only places, hides and orders.
  homeScreen: {
    metaTitle: "Головна",
    heading: "Головна",
    intro:
      "Які блоки є на головній і в якому порядку. Вміст блоків редагується в «Банерах» і «Каруселях».",
    howItWorks:
      "Опублікована карусель сама на головній не зʼявляється — її треба поставити блоком: «Додати блок» тут або «Додати на головну» в «Каруселях». Зміни порядку й вмикання діють на сайті одразу.",
    add: "Додати блок",
    reorderHint:
      "Перетягніть блок за значок ліворуч, щоб змінити його місце на сторінці.",
    reorderHintMobile: "Порядок змінюють стрілки «Вище» й «Нижче».",
    gridLabel: "Блоки головної",
    colBlock: "Блок",
    colSchedule: "Запланований показ",
    colShown: "Показ на сайті",
    loadError: "Не вдалося завантажити блоки головної.",
    retry: "Спробувати ще раз",
    empty: "На головній ще немає жодного блоку.",
    // «· системний» after the name.
    kind: {
      system: "системний",
      tabs: "вкладки",
      carousel: "карусель",
    },
    // What fills a singleton block, and where its content is changed.
    summary: {
      hero: "Банери → місце «Головний слайдер»",
      trust: "Доставка, оплата, гарантія — тексти змінює розробник",
      categoryNav: "Кореневі категорії, що показуються на сайті",
      promoBanner: "Банери → місце «Промо-банер»",
      recentlyViewed:
        "Свої товари для кожного покупця; новому відвідувачу блок не показується",
      newsletter:
        "Форма підписки на головній і на сторінці «Акції» · хто підписався — у «Підписниках»",
    },
    tabsSummary: (count: number) =>
      `${countLabel(count, ["вкладка", "вкладки", "вкладок"])} — каруселі`,
    carouselNotPublished: "карусель не опублікована",
    orphanSummary: "Карусель видалили в «Каруселях» — блок лишився порожнім",
    // Yellow rows (ДН-4.8): why the site shows nothing, and what to do.
    warnOrphaned:
      "На сайті блок не показується. Замініть карусель або приберіть блок.",
    warnCarouselNotPublished: (title: string) =>
      `Карусель «${title}» не опублікована — на сайті блок не показується, доки її не опублікують.`,
    warnCarouselEmpty:
      "Карусель зараз без товарів — на сайті блок не показується, доки в ній не зʼявляться товари в наявності.",
    warnTabsEmpty:
      "Жодна вкладка зараз не показує товарів — на сайті замість них будуть автоматичні вкладки.",
    warnScheduled: (date: string) => `До ${date} блок на сайті не видно.`,
    scheduledFrom: (dateTime: string) => `з ${dateTime}`,
    duplicateNote: (where: string) =>
      `Ця карусель стоїть на головній ще раз (${where}) — покупець побачить ті самі товари двічі.`,
    // The «Показується» switch and its state in words.
    shown: "Показується",
    hidden: "Сховано",
    scheduled: "Заплановано",
    toggleAria: (name: string) => `Показувати «${name}» на головній`,
    toastShown: (name: string) =>
      `Блок «${name}» знову показується на головній.`,
    toastHidden: (name: string) => `Блок «${name}» сховано з головної.`,
    toastStatusFailed: "Не вдалося змінити показ блоку",
    // Below md the drag handle gives way to two buttons (ДН-4.10).
    moveUp: (name: string) => `Вище: «${name}»`,
    moveDown: (name: string) => `Нижче: «${name}»`,
    rowActionsAria: (name: string) => `Дії з блоком «${name}»`,
    replaceCarousel: "Замінити карусель…",
    openCarousel: "Відкрити карусель",
    editTabs: "Редагувати вкладки…",
    schedule: "Запланувати показ…",
    openBanners: "Відкрити «Банери»",
    remove: "Прибрати з головної…",
    // ДН-4.9 — the AlertDialog. A singleton block has no «Прибрати» at all.
    removeTitle: (name: string) => `Прибрати блок «${name}» з головної?`,
    removeCarousel: (title: string) =>
      `Блок зникне з головної одразу. Сама карусель «${title}» лишиться в розділі «Каруселі» — її можна поставити назад будь-коли.`,
    removeOther:
      "Блок зникне з головної одразу. Його каруселі лишаться в розділі «Каруселі» — їх можна поставити назад будь-коли.",
    removeHideInstead:
      "Щоб сховати блок на час, скористайтеся перемикачем «Показується» — тоді він залишиться на своєму місці.",
    removeConfirm: "Прибрати з головної",
    toastRemoved: (name: string) => `Блок «${name}» прибрано з головної`,
    toastRemoveFailed: "Не вдалося прибрати блок",
    removeSystemRefused:
      "Цей блок системний: його можна сховати чи переставити, але не прибрати.",
    // The page schema beside the list (desktop only, decorative).
    schemaTitle: "Так стоїть на сайті",
    schemaHeader: "Шапка · меню · пошук",
    schemaFooter: "Футер · контакти",
    schemaHint:
      "Номер = місце у списку. Закреслені блоки сховано; пунктир — заплановано.",
    // TASK-2673: a stale 409 on publish / unpublish from the list (Rule 8d).
    toastStatusStale: "Блок щойно змінив інший співробітник — список оновлено",
  },

  // --- «Додати блок» / edit a block / schedule it (plan 186, TASK-662, ДН-4.5–4.6)
  homeBlockDialog: {
    addTitle: "Додати блок на головну",
    addDescription:
      "Блок показує карусель або кілька каруселей вкладками. Слайдер, банер, категорії й підписка вже є на головній — їх можна лише переставити чи сховати.",
    replaceTitle: (name: string) => `Замінити карусель у блоці «${name}»`,
    editTabsTitle: (name: string) => `Вкладки блоку «${name}»`,
    editDescription: "Якщо блок показується, зміни діють на сайті одразу.",
    typeLabel: "Тип блоку",
    typeCarousel: "Карусель",
    typeCarouselHint: "Один рядок товарів із заголовком",
    typeTabs: "Вкладки",
    typeTabsHint: "Кілька каруселей під одним заголовком, покупець перемикає",
    carouselLabel: "Яку карусель показати",
    carouselHint:
      "Карусель, що вже стоїть на головній, можна поставити ще раз — але покупець побачить ті самі товари двічі.",
    notOnHome: "не на головній",
    duplicateWarning: (title: string, where: string) =>
      `«${title}» уже стоїть на головній (${where}) — покупець побачить ті самі товари двічі.`,
    carouselsLoading: "Завантажуємо каруселі…",
    carouselsLoadError: "Не вдалося завантажити каруселі. Спробуйте ще раз.",
    carouselsForbidden:
      "Щоб обрати карусель, потрібне ще й право переглядати каруселі; його дає власник у розділі «Співробітники».",
    noCarousels:
      "Каруселей ще немає — спершу створіть карусель у розділі «Каруселі».",
    titleLabel: "Заголовок блоку",
    titleHint: "Над вкладками на сайті.",
    tabsLabel: "Вкладки — у тому порядку, як на сайті",
    tabsHint:
      "Назва вкладки — назва каруселі. Щоб змінити, перейменуйте карусель.",
    tabsEmpty: "Вкладок ще немає — додайте першу.",
    tabUp: (name: string) => `Вкладку «${name}» вище`,
    tabDown: (name: string) => `Вкладку «${name}» нижче`,
    tabRemove: (name: string) => `Прибрати вкладку «${name}»`,
    newTabLabel: "Карусель для нової вкладки",
    newTabPlaceholder: "Оберіть карусель…",
    addTab: "Додати вкладку",
    alsoOnHome: (where: string) => `ще й ${where}`,
    positionLabel: "Куди поставити",
    showLabel: "Показ",
    showNow: "Одразу",
    showDraft: "Чернетка",
    showScheduled: "Запланувати",
    draftHint:
      "Блок стане на своє місце схованим — увімкніть «Показується», коли буде готово.",
    scheduledAtLabel: "Показати з",
    scheduledAtHint: "До того блок на сайті не видно.",
    cancel: "Скасувати",
    submitAdd: "Додати блок",
    submitSchedule: "Запланувати блок",
    submitSave: "Зберегти",
    errors: {
      carouselRequired: "Оберіть карусель",
      titleRequired: "Вкажіть заголовок блоку",
      // TASK-1984: the DTO's `@MaxLength(255)` on a tabs block's title.
      titleMax: (max: number) =>
        `Заголовок має містити не більше ${max} символів`,
      tabsRequired: "Додайте хоча б одну вкладку",
      tabsTooMany: (max: number) => `Не більше ${max} вкладок в одному блоці`,
      scheduledAtRequired: "Вкажіть дату й час показу",
      scheduledAtPast: "Оберіть момент у майбутньому",
    },
    toastAdded: (name: string) => `Блок «${name}» додано на головну`,
    toastSaved: (name: string) => `Блок «${name}» збережено`,
    toastFailed: "Не вдалося зберегти блок",
    // «Запланувати показ…» from the row menu.
    scheduleTitle: (name: string) => `Запланувати показ «${name}»`,
    scheduleDescription:
      "До цього моменту блок на сайті не показується, потім зʼявиться сам на своєму місці.",
    scheduleSubmit: "Запланувати",
    toastScheduled: (name: string, when: string) =>
      `Блок «${name}» зʼявиться на головній ${when}`,
  },

  // ── «Подивитись на сайті» (TASK-670, план 186, макет SitePreview ДП-1…ДП-10) ──
  // Одне правило для шапки форми товару, сторінки, статті та «Головної»: те, що
  // вже видно на сайті, — «Відкрити на сайті ↗» звичайним посиланням; те, чого
  // не видно (приховане, чернетка, заплановане), — «Подивитись на сайті»:
  // тимчасове посилання на 24 години, за яким неопубліковане видно на вітрині.
  sitePreview: {
    openOnSite: "Відкрити на сайті",
    viewOnSite: "Подивитись на сайті",
    issuing: "Готуємо посилання…",
    readyTitle: "Посилання на прев'ю готове",
    whatProduct:
      "Відкриває товар на сайті так, як його побачить покупець, — хоча зараз він прихований.",
    whatPage:
      "Відкриває сторінку на сайті так, як її побачать відвідувачі, — хоча вона ще не опублікована.",
    whatPost:
      "Відкриває статтю на сайті так, як її побачать читачі, — хоча вона ще не опублікована.",
    whatPostScheduled: (when: string) =>
      `Відкриває статтю на сайті так, як її побачать читачі ${when}.`,
    whatHome:
      "Відкриває головну такою, як вона буде з усіма запланованими й прихованими блоками.",
    linkLabel: "Посилання на прев'ю",
    copy: "Копіювати",
    copied: "Скопійовано",
    copyFailed: "Не вдалося — скопіюйте вручну",
    copyAria: "Копіювати посилання на прев'ю",
    validUntil: (when: string) => `Діє до ${when} — 24 години`,
    warning:
      "Будь-хто з посиланням побачить неопубліковане. Надсилайте його лише своїм; якщо воно потрапило не туди — «Відкликати всі прев'ю» в налаштуваннях SEO.",
    openPreview: "Відкрити прев'ю",
    issueFailed: "Не вдалося створити посилання на прев'ю.",
    retry: "Спробувати ще раз",
    dirtyTitle: "У формі є незбережені зміни",
    dirtyBody:
      "Прев'ю показує те, що збережено. Збережіть, щоб побачити й те, що ви щойно змінили.",
    viewSaved: "Подивитись збережене",
    saveAndView: "Зберегти й подивитись",
    saving: "Зберігаємо…",
    saveFailed:
      "Зміни не збереглися, тож прев'ю ще не створене. Перевірте форму й спробуйте ще раз.",

    // /settings/seo — «Прев'ю чернеток» (ДП-8, ДП-9).
    settingsHeading: "Прев'ю чернеток",
    settingsIntro:
      "Кнопка «Подивитись на сайті» на товарі, сторінці, статті й «Головній» дає посилання, за яким неопубліковане видно на самому сайті. Посилання діє 24 години й не потрапляє в Google.",
    settingsRevokeNote:
      "Якщо посилання потрапило не туди — скажімо, його переслали в загальний чат, — відкличте всі одразу. Окремо відкликати одне посилання не можна.",
    revokeAll: "Відкликати всі прев'ю",
    revokeTitle: "Відкликати всі посилання на прев'ю?",
    revokeBody:
      "Усі видані посилання — на товари, сторінки, статті й «Головну» — одразу перестануть працювати: замість чернетки людина побачить звичайну сторінку сайту. Нове посилання можна створити знову кнопкою «Подивитись на сайті».",
    revokeConfirm: "Відкликати всі",
    toastRevoked: "Усі посилання на прев'ю відкликано",
    toastRevokeFailed: "Не вдалося відкликати посилання. Спробуйте ще раз.",
  },
} as const;

export type AdminDictionary = typeof dict;
