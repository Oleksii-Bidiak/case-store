import type { Metadata } from "next";
import { OrderCreateView } from "@/widgets";
import { PERM } from "@/entities/permission";
import { PermissionGate } from "@/entities/session";
import { dict } from "@/shared/config";

export const metadata: Metadata = {
  title: dict.orders.createMetaTitle,
};

interface NewOrderPageProps {
  // TASK-2048: `?copyOf=<id>` — «Створити копію» starts from that order.
  // TASK-2049: `?replacementOf=<returnId>` — «Заміна із заліком» starts from
  // that return.
  searchParams: Promise<{
    copyOf?: string | string[];
    replacementOf?: string | string[];
  }>;
}

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function NewOrderPage({
  searchParams,
}: NewOrderPageProps) {
  const { copyOf, replacementOf } = await searchParams;
  const sourceId = first(copyOf);
  const returnId = first(replacementOf);

  // TASK-715: `POST /admin/orders` needs `orders:write`. Without it the form
  // would be filled in only to be refused on «Створити», so a session that
  // typed the URL gets one refusal instead of the form.
  return (
    <PermissionGate
      permission={PERM.ordersWrite}
      title={dict.orders.createForbidden}
      hint={dict.orders.createForbiddenHint}
    >
      <OrderCreateView
        copyOf={sourceId || undefined}
        replacementOf={returnId || undefined}
      />
    </PermissionGate>
  );
}
