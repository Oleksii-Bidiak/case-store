import { Suspense } from "react";
import type { Metadata } from "next";
import { OrderDetailSkeleton, OrderDetailView } from "@/widgets";
import { dict } from "@/shared/config";

interface OrderDetailPageProps {
  params: Promise<{ id: string }>;
  // TASK-1977: `from` — the list query the card was opened with; the view
  // turns it into the «← Замовлення» href (only ever a query of `/orders`).
  searchParams: Promise<{ from?: string | string[] }>;
}

// TASK-2051: an order is named by its human number, and this runs on the
// server with no session — it knows the id and nothing else. So the tab starts
// generic and `OrderDetailView` puts «#10045» in once the order is loaded.
export const metadata: Metadata = {
  title: dict.orders.metaTitleDetailPending,
};

export default async function OrderDetailPage({
  params,
  searchParams,
}: OrderDetailPageProps) {
  const { id } = await params;
  const { from } = await searchParams;

  return (
    <Suspense fallback={<OrderDetailSkeleton />}>
      <OrderDetailView orderId={id} from={from} />
    </Suspense>
  );
}
