import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц2 «Каталог: категорія → товар → група й колір» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts`: the admin shell's help sheet imports the data, and must not drag
 * the product form into its bundle. The Playwright spec walks these very
 * steps (`e2e/admin-scenarios.spec.ts`, checks in `e2e/scenarios/catalog.ts`).
 *
 * Every on-screen name comes from the dictionary; the step texts around them
 * are written here.
 */

const categoriesHeading = ui("categories", "heading");
const categoriesAdd = ui("categories", "add");
const categoryName = ui("categoryForm", "name");
const categoryCreate = ui("categories", "createSubmit");
const categoryCreated = ui("categories", "toastCreated");
const categoryActive = ui("categoryForm", "active");
const treeEdit = ui3("categories", "tree", "edit");

const attributesHeading = ui("attributeDefinitions", "heading");
const attributeAdd = ui("attributeDefinitions", "add");
const attributeKey = ui("attributeDefinitions", "key");
const attributeLabel = ui("attributeDefinitions", "label");
const attributeType = ui("attributeDefinitions", "type");
const attributeOptions = ui("attributeDefinitions", "options");
const attributeSubmit = ui("attributeDefinitions", "submitCreate");
const attributeFilterable = ui("attributeDefinitions", "isFilterable");
const typeBoolean = ui("attributeDefinitions", "typeBoolean");
const typeSelect = ui("attributeDefinitions", "typeSelect");
const filterableBadge = ui("attributeDefinitions", "filterableBadge");

const productsHeading = ui("products", "heading");
const productsAdd = ui("products", "add");
const productName = ui("productForm", "name");
const productPrice = ui("productForm", "price");
const productCategory = ui("productForm", "category");
const productCreate = ui("products", "createSubmit");
const draftCreated = ui("products", "toastDraftCreated");
const sectionSpecs = ui("productForm", "sectionSpecs");
const sectionPhotos = ui("productForm", "sectionPhotos");
const noCategory = ui("productSpecs", "noCategory");
const productAttributes = ui("productForm", "attributes");

const save = ui("common", "save");
const unsaved = ui("canon", "unsavedChanges", "…");
const discard = ui("canon", "discardChanges");
const leaveTitle = ui("canon", "unsavedLeaveTitle");
const productUpdated = ui("products", "toastUpdated");

const publishHeading = ui("productPublish", "heading");
const publish = ui("productPublish", "publish");
const published = ui("productPublish", "toastPublished");
const liveBadge = ui("productPublish", "liveBadge");
const draftBadge = ui("productPublish", "draftBadge");
const checkName = ui3("productPublish", "checks", "name");
const checkCategory = ui3("productPublish", "checks", "category");
const checkPrice = ui3("productPublish", "checks", "price");
const checkPhoto = ui3("productPublish", "checks", "photo");
const requiredMark = ui("productPublish", "requiredMark");
const hiddenLive = ui("productPublish", "hiddenByCategoryLive");
const hiddenTail = ui("productPublish", "hiddenByCategoryTail");

const groupsHeading = ui("productGroups", "heading");
const groupsAdd = ui("productGroups", "add");
const groupName = ui("productGroupForm", "name");
const addAxis = ui("productGroupForm", "addAxis");
const groupCreate = ui("productGroups", "createSubmit");
const groupActive = ui("productGroupForm", "active");
const addPositions = ui("productGroups", "addPositions");
const pickerSubmit = ui("productGroups", "pickerSubmit", 1);
const positionsHeading = ui("productGroups", "positionsHeading");
const pickerHint = ui("productGroups", "pickerHint");

const bulkGroup = ui("products", "bulkGroup");
const bulkColor = ui("products", "bulkColor");
const grouped = ui("products", "toastGrouped", "…");
const toastUndo = ui("canon", "undo");
const bulkUndo = ui3("products", "bulk", "undo");
const bulkMore = ui3("common", "registry", "bulkMoreAria");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const writeCategories = {
  permission: PERM.categoriesWrite,
  phrase: "створювати й змінювати категорії",
};
const writeAttributes = {
  permission: PERM.attributesWrite,
  phrase: "змінювати шаблони характеристик",
};
const writeProducts = {
  permission: PERM.productsWrite,
  phrase: "редагувати товари й ціни",
};
const writeGroups = {
  permission: PERM.productsWrite,
  phrase: "створювати й змінювати групи",
};

export const CATALOG_SCENARIO: Scenario = {
  id: "catalog",
  title: "Каталог: категорія → товар → група й колір",
  summary: `Від порожньої категорії до товару на сайті: характеристики й фільтри, публікація, а потім група — кілька товарів однією карткою з перемикачем кольору.`,
  steps: [
    {
      id: "catalog.category",
      route: "/categories/new",
      entry: "/categories",
      target: { role: "button", label: categoryCreate },
      do: `«${categoriesAdd.text}» → «${categoryName.text}» → «${categoryCreate.text}». Перемикач «${categoryActive.text}» увімкнено одразу.`,
      expect: `«${categoryCreated.text}», і ви знову в дереві «${categoriesHeading.text}» — картка категорії сама не відкривається.`,
      rights: [writeCategories],
    },
    {
      id: "catalog.attributes",
      route: "/categories/[id]/edit",
      entry: "/categories",
      target: { role: "button", label: attributeAdd },
      do: `Розділ «${attributesHeading.text}» є лише на редагуванні: у дереві «⋯» рядка → «${treeEdit.text}» → «${attributeAdd.text}» → «${attributeKey.text}» (латиницею, з літери: material), «${attributeLabel.text}», «${attributeType.text}»; для «${typeSelect.text}» — ще «${attributeOptions.text}» → «${attributeSubmit.text}». «${attributeFilterable.text}» можна лише для «${typeBoolean.text}» і «${typeSelect.text}».`,
      expect: `Характеристика збережена одразу, без «${save.text}» форми, і стоїть у списку — з позначкою «${filterableBadge.text}», якщо це фільтр. Підкатегорії її успадковують. Вітрина показує лише кілька перших фільтрів — скільки, пише рядок під заголовком; це підказка, а не заборона.`,
      rights: [writeAttributes],
    },
    {
      id: "catalog.product",
      route: "/products/new",
      entry: "/products",
      target: { role: "button", label: productCreate },
      do: `«${productsAdd.text}» → «${productName.text}», «${productPrice.text}», «${productCategory.text}» → «${productCreate.text}». Фото й «${sectionSpecs.text}» можна заповнити вже тут; поки категорію не вибрано, розділ каже: «${noCategory.text}»`,
      expect: `Товар створено прихованим — відкрилась його сторінка редагування з повідомленням «${draftCreated.text}» На сайті його ще немає.`,
      rights: [writeProducts],
    },
    {
      id: "catalog.edit",
      route: "/products/[id]/edit",
      entry: "/products",
      target: { role: "button", label: save },
      do: `«${sectionPhotos.text}» зберігаються одразу — при завантаженні, зміні порядку чи видаленні. Решту полів (ціна, залишок, опис, «${sectionSpecs.text}») зберігає «${save.text}» унизу сторінки.`,
      expect: `Поки є незбережене, внизу видно «${unsaved.text}» і «${discard.text}»; після «${save.text}» — «${productUpdated.text}». Посилання в адмінці з незбереженим питає «${leaveTitle.text}», перезавантаження — попередження браузера, а кнопка «Назад» браузера не питає нічого.`,
      rights: [writeProducts],
    },
    {
      id: "catalog.publish",
      route: "/products/[id]/edit",
      entry: "/products",
      target: { role: "button", label: publish },
      do: `Панель «${publishHeading.text}»: «${requiredMark.text}» — «${checkName.text}», «${checkCategory.text}», «${checkPrice.text}», «${checkPhoto.text}». Опис, залишок, характеристики й сумісність — лише поради. Усе обов'язкове є → «${publish.text}».`,
      expect: `Поки бракує обов'язкового, кнопка недоступна. Після натискання — «${published.text}», мітка «${liveBadge.text}».`,
      rights: [writeProducts],
    },
    {
      id: "catalog.hiddenCategory",
      route: "/products/[id]/edit",
      entry: "/products",
      target: { role: "heading", label: publishHeading },
      do: `Товар опубліковано, а на сайті його немає? Подивіться в «${publishHeading.text}»: якщо прихована його категорія чи батьківська, там написано «${hiddenLive.text}«…»${hiddenTail.text}» з посиланням на неї. Відкрийте її → «${categoryActive.text}» → «${save.text}».`,
      expect: `Поки категорія прихована, мітка — «${draftBadge.text}», хоча товар опубліковано; публікувати це не заважає. Щойно категорію показано, товар з'являється на сайті сам.`,
      rights: [writeCategories],
    },
    {
      id: "catalog.group",
      route: "/product-groups/new",
      entry: "/product-groups",
      target: { role: "button", label: groupCreate },
      do: `Група — кілька окремих товарів, які сайт показує однією карткою з перемикачем (колір, пам'ять). «${groupsAdd.text}» → «${groupName.text}» → «${addAxis.text}» → назва вибору точно як ключ у полі «${productAttributes.text}» товарів (напр. «Колір»), інакше перемикач не знайде варіант → «${groupCreate.text}».`,
      expect: `Група з'явилась у списку «${groupsHeading.text}». «${groupActive.text}» на сайт не впливає: щоб сховати один варіант, приховайте сам товар.`,
      rights: [writeGroups],
    },
    {
      id: "catalog.positions",
      route: "/product-groups/[id]/edit",
      entry: "/product-groups",
      target: { role: "button", label: addPositions },
      do: `Позиції додають на сторінці групи — відкрийте її зі списку: «${addPositions.text}» → знайдіть товар за назвою → позначте → «${pickerSubmit.text}». ${pickerHint.text}`,
      expect: `Товар з'явився в розділі «${positionsHeading.text}» групи.`,
      rights: [writeGroups],
    },
    {
      id: "catalog.bulk",
      route: "/products",
      entry: "/products",
      target: { role: "button", label: bulkGroup },
      do: `Кілька товарів одразу: позначте рядки в «${productsHeading.text}» → «${bulkGroup.text}» або «${bulkColor.text}» (колір пишеться і у вибір групи, і у фільтр «Колір»).`,
      expect: `«${grouped.text}»; позначені рядки лишаються позначеними — можна одразу наступну дію. Повернути останню дію: «${toastUndo.text}» у тому ж повідомленні або «${bulkUndo.text}» у меню «⋯» («${bulkMore.text}»).`,
      rights: [writeProducts],
    },
  ],
};
