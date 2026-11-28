"use client";

import { useEffect, useState } from "react";
import { PrintIcon } from "@/components/icons";

// The print page opens in its own tab, so the tab showing the orders has no
// way to know the printed flag changed. PrintInvoiceButton announces the ids
// it saved on this channel, and open orders pages turn those green right away.
// This is plain local state on purpose: re-fetching with router.refresh() here
// intermittently received the new data without ever showing it.
export const ORDERS_PRINTED_CHANNEL = "orders-printed";

export function usePrintedOrderIds(): ReadonlySet<string> {
  const [printedIds, setPrintedIds] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const channel = new BroadcastChannel(ORDERS_PRINTED_CHANNEL);
    channel.onmessage = (event: MessageEvent<string[]>) => {
      setPrintedIds((current) => new Set([...current, ...event.data]));
    };
    return () => channel.close();
  }, []);

  return printedIds;
}

// The labelled print button on the order detail page — same red/green rule as
// PrintLinkButton in the orders table.
export function OrderDetailPrintLink({ orderId, printed }: { orderId: string; printed: boolean }) {
  const printedIds = usePrintedOrderIds();
  const isPrinted = printed || printedIds.has(orderId);

  return (
    <a
      href={`/admin/orders/${orderId}/print`}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-2 rounded-full px-5 py-3 text-[0.72rem] font-semibold uppercase tracking-[0.18em] transition ${
        isPrinted ? "bg-[#dcefe1] text-[#296b45] hover:bg-[#cbe6d5]" : "bg-[#f6dcd6] text-[#8a3f34] hover:bg-[#f0c9c1]"
      }`}
    >
      <PrintIcon className="h-4 w-4" />
      {isPrinted ? "تمت الطباعة" : "طباعة فاتورة الشحن"}
    </a>
  );
}
