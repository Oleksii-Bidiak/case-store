-- TASK-2528: the owner can hide the dashboard's «Запуск магазину» card. One flag on the
-- existing SEO-settings singleton rather than a new table. The app writes it with raw SQL
-- that does not move `updated_at`, the SEO form's edit version.

-- AlterTable
ALTER TABLE "seo_settings" ADD COLUMN     "launch_checklist_hidden" BOOLEAN NOT NULL DEFAULT false;
