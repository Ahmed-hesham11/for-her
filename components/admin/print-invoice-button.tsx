"use client";

import { useState } from "react";
import { ORDERS_PRINTED_CHANNEL } from "@/components/admin/order-print-status";
import { PrintIcon } from "@/components/icons";
import { updateOrderPrintedAction } from "@/lib/admin/actions";

export function PrintInvoiceButton({ orderIds }: { orderIds: string[] }) {
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "failed">("idle");

  const handlePrint = async () => {
    // window.print() has to fire directly from the click's call stack (some
    // browsers block it otherwise) — so it runs first, before anything is
    // awaited, and the printed-flag updates never delay the print dialog.
    window.print();

    setSaveState("saving");
    const results = await Promise.all(
      orderIds.map((orderId) => updateOrderPrintedAction(orderId, true).catch(() => ({ error: "REQUEST_FAILED" }))),
    );
    setSaveState(results.some((result) => result.error) ? "failed" : "saved");

    // Only the ids that actually saved, so a failed one stays red.
    const channel = new BroadcastChannel(ORDERS_PRINTED_CHANNEL);
    channel.postMessage(orderIds.filter((_, index) => !results[index].error));
    channel.close();
  };

  return (
    <div className="print:hidden flex items-center gap-3">
      <span role="status" className={`text-[0.72rem] ${saveState === "failed" ? "text-[#8a3f34]" : "text-[#296b45]"}`}>
        {saveState === "saving" ? "جاري حفظ حالة الطباعة…" : null}
        {saveState === "saved" ? "تم تسجيل الطباعة" : null}
        {saveState === "failed" ? "تعذّر تسجيل الطباعة، اضغط طباعة مرة أخرى" : null}
      </span>
      <button
        type="button"
        onClick={handlePrint}
        disabled={saveState === "saving"}
        className="inline-flex items-center gap-2 rounded-full bg-[#1d1a19] px-5 py-3 text-[0.72rem] font-semibold uppercase tracking-[0.18em] text-white transition hover:bg-[#332d2b] disabled:opacity-60"
      >
        <PrintIcon className="h-4 w-4" />
        طباعة {orderIds.length > 1 ? `(${orderIds.length})` : ""}
      </button>
    </div>
  );
}
