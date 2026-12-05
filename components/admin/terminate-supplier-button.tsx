"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { restoreSupplierAction, terminateSupplierAction } from "@/lib/admin/actions";

export function TerminateSupplierButton({ supplierId, supplierName, isActive }: { supplierId: string; supplierName: string; isActive: boolean }) {
  const router = useRouter();
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const handleClick = async () => {
    if (isSaving) return;
    const ok = window.confirm(
      isActive
        ? `إنهاء التعاقد مع "${supplierName}"؟\n\nسيتم تعطيل المورد وتعطيل كل منتجاته، ما عدا المنتجات التي يوفّرها مورد آخر نشط.`
        : `إعادة التعاقد مع "${supplierName}"؟\n\nسيتم تفعيل المورد وإعادة تفعيل المنتجات التي تم تعطيلها عند إنهاء التعاقد.`,
    );
    if (!ok) return;

    setIsSaving(true);
    setError("");
    setMessage("");
    if (isActive) {
      const result = await terminateSupplierAction(supplierId);
      if (result.error) setError(result.error);
      else setMessage(`تم إنهاء التعاقد. تم تعطيل ${result.deactivated} منتج، وبقي ${result.kept} منتج مشترك مع موردين آخرين.`);
    } else {
      const result = await restoreSupplierAction(supplierId);
      if (result.error) setError(result.error);
      else setMessage(`تمت إعادة التعاقد. تم تفعيل ${result.reactivated} منتج.`);
    }
    setIsSaving(false);
    router.refresh();
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={isSaving}
        className={`inline-flex items-center justify-center rounded-full border px-5 py-3 text-[0.72rem] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
          isActive ? "border-[#e0b4aa] bg-[#fff5f3] text-[#7a3a32] hover:bg-[#fbe6e1]" : "border-[#cbe6d5] bg-[#eefaf3] text-[#1e5b3d] hover:bg-[#dcefe1]"
        }`}
      >
        {isSaving ? "جارٍ التنفيذ..." : isActive ? "إنهاء التعاقد مع المورد" : "إعادة التعاقد مع المورد"}
      </button>
      {error ? <p className="text-sm text-[#7a3a32]">{error}</p> : null}
      {message ? <p className="text-sm text-[#1e5b3d]">{message}</p> : null}
    </div>
  );
}
