import { PERM } from "@/entities/permission";
import { ui, ui3, type Scenario } from "@/shared/lib/scenario";

/**
 * Сц7 «Другий співробітник» (B-14, TASK-2526).
 *
 * A SECOND public entry of the slice, deliberately not re-exported from its
 * `index.ts` — see `features/return-decide/scenario.ts`. It lives here because
 * the hiring wizard is the scenario's main action; the template, the action
 * log and the staff card are walked by their own names.
 *
 * The main path of B-14 is a deputy ADMIN, which only the owner may appoint —
 * so that step is `ownerOnly`, and the manager branch follows it for everyone
 * else (a deputy is never offered the admin level at all).
 *
 * Every on-screen name comes from the dictionary through `ui(...)`.
 */

// Steps 1 and 3 — the wizard.
const navStaff = ui("nav", "staff");
const create = ui("staff", "create");
const stepWho = ui("staff", "stepWho");
const email = ui("staff", "fieldEmail");
const next = ui("staff", "next");
const stepAccess = ui("staff", "stepAccess");
const adminOption = ui("staff", "levelAdminOption");
const managerOption = ui("staff", "levelManagerOption");
const ownerOnlyNote = ui("staff", "levelAdminOwnerOnly");
const promoteConfirm = ui("staff", "promoteConfirm");
const stepLogin = ui("staff", "stepLogin");
const password = ui("staff", "fieldPassword");
const template = ui("staff", "fieldTemplate");
const createSubmit = ui("staff", "createSubmit");
const viewOnly = ui("common", "viewOnly");

// Step 2 — the permission template.
const templatesNav = ui("staff", "templatesNav");
const templateCreate = ui("staff", "templateCreate");
const templateName = ui("staff", "templateName");
const save = ui("common", "save");

// Step 4 — the action log.
const navAudit = ui("nav", "auditLog");
const auditHeading = ui("auditLog", "heading");
const colWhen = ui("auditLog", "colWhen");
const colWho = ui("auditLog", "colWho");
const colAction = ui("auditLog", "colAction");
const colEntity = ui("auditLog", "colEntity");
const columns = ui3("common", "registry", "columns");
const filters = ui3("common", "registry", "filters");
const filterActor = ui("auditLog", "filterActor");

// Step 5 — switching access off.
const tabAccount = ui("staff", "tabAccount");
const statusHeading = ui("staff", "statusHeading");
const deactivate = ui("staff", "statusDeactivate");
const deactivated = ui("staff", "statusToastDeactivated");
const activate = ui("staff", "statusActivate");

/** Rights, worded exactly as the section help words them (`help-content.ts`). */
const manageStaff = {
  permission: PERM.staffWrite,
  phrase: "створювати службові акаунти та видавати права",
};
const readAudit = {
  permission: PERM.auditRead,
  phrase: "читати журнал дій",
};

export const STAFF_SCENARIO: Scenario = {
  id: "staff",
  title: "Другий співробітник",
  summary:
    "Додати адміністратора або менеджера з шаблоном прав, побачити його дії в журналі й вимкнути доступ, коли людина піде.",
  steps: [
    {
      id: "staff.admin",
      route: "/staff",
      entry: "/staff",
      target: { role: "radio", label: adminOption },
      do: `«${navStaff.text}» → «${create.text}» → «${stepWho.text}»: «${email.text}» (це логін) та ім'я → «${next.text}» → «${stepAccess.text}»: «${adminOption.text}» → «${next.text}» → «${promoteConfirm.text}» → «${stepLogin.text}»: «${password.text}» → «${createSubmit.text}».`,
      expect: `Відкривається картка нового адміністратора. Пароль передаєте особисто — листа-запрошення немає. Адміністратор бачить усе, крім керування власником та іншими адміністраторами й передачі власності. Решта замість цього варіанта бачить «${ownerOnlyNote.text}»`,
      rights: [manageStaff],
      ownerOnly: true,
    },
    {
      id: "staff.template",
      route: "/staff/templates",
      entry: "/staff/templates",
      target: { role: "button", label: templateCreate },
      do: `Менеджеру — лише потрібне. «${navStaff.text}» → «${templatesNav.text}» → «${templateCreate.text}» → «${templateName.text}», галочки прав → «${save.text}».`,
      expect: `Шаблон у списку. Він копіюється на людину: зміна шаблону потім не змінює прав тих, хто вже працює.`,
      rights: [manageStaff],
    },
    {
      id: "staff.manager",
      route: "/staff",
      entry: "/staff",
      target: { role: "button", label: createSubmit },
      do: `«${create.text}» → «${stepWho.text}» → «${next.text}» → «${stepAccess.text}»: «${managerOption.text}», «${template.text}» — ваш шаблон (галочки скопіюються, їх можна доналаштувати) → «${next.text}» → «${stepLogin.text}» → «${createSubmit.text}».`,
      expect: `Відкривається картка менеджера з правами шаблону. Менеджер бачить у меню лише свої розділи; без права змінювати екран каже, що можна лише переглядати, — наприклад, «${viewOnly.text}»`,
      rights: [manageStaff],
    },
    {
      id: "staff.audit",
      route: "/audit-log",
      entry: "/audit-log",
      target: { role: "heading", label: auditHeading },
      do: `«${navAudit.text}»: «${colWhen.text}», «${colWho.text}», «${colAction.text}» (колонку «${colEntity.text}» вмикають у «${columns.text}»). Дії однієї людини — «${filters.text}» → «${filterActor.text}».`,
      expect: `Створення співробітника й застосування шаблону — окремі записи. Записи не редагуються й не видаляються; журнал бачать лише власник і адміністратори.`,
      rights: [readAudit],
    },
    {
      id: "staff.deactivate",
      route: "/staff/[id]",
      entry: "/staff",
      target: { role: "button", label: deactivate },
      do: `Людина пішла: її картка → вкладка «${tabAccount.text}» → «${statusHeading.text}» → «${deactivate.text}» (або те саме в меню «⋯» картки). Підтвердження не питає.`,
      expect: `З'являється «${deactivated.text}». Усі сесії людини завершено — з наступної дії вона вже не в панелі, а її дії в журналі лишаються. Повернути — «${activate.text}».`,
      rights: [manageStaff],
    },
  ],
};
