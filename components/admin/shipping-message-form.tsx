"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { updateShippingMessageAction } from "@/lib/admin/actions";
import { SHIPPING_MESSAGE_MAX_LENGTH } from "@/lib/shipping-message";

export function ShippingMessageForm({ message }: { message: string }) {
  const router = useRouter();
  const [value, setValue] = useState(message);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    if (isSaving) return;
    setIsSaving(true);
    const { error: saveError } = await updateShippingMessageAction(value);
    setIsSaving(false);

    if (saveError) {
      setError(saveError);
      return;
    }
    setSuccess(value.trim() ? "تم حفظ الرسالة، وهي ظاهرة للعملاء الآن." : "تم الحفظ. لا توجد رسالة ظاهرة للعملاء.");
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-[20px] border border-[#eadfd7] bg-[#fbf8f5] p-6">
      <label className="block space-y-2 text-sm text-[#4a4442]">
        <span>نص الرسالة</span>
        <textarea
          rows={4}
          dir="auto"
          maxLength={SHIPPING_MESSAGE_MAX_LENGTH}
          value={value}
          onChange={(event) => { setValue(event.target.value); setSuccess(""); }}
          placeholder="مثال: التوصيل خلال 3 إلى 5 أيام عمل."
          className="w-full rounded-[16px] border border-[#e4d4cd] bg-white px-4 py-3 text-sm outline-none focus:border-[#c8a78f]"
        />
        <span className="flex justify-between gap-3 text-xs text-[#8a7c78]">
          <span>اترك الخانة فارغة ثم احفظ لإخفاء الرسالة.</span>
          <span>{value.length}/{SHIPPING_MESSAGE_MAX_LENGTH}</span>
        </span>
      </label>

      {error ? <p role="alert" className="rounded-2xl border border-[#f1c9c0] bg-[#fff5f3] px-3 py-2 text-sm text-[#7a3a32]">{error}</p> : null}
      {success ? <p role="status" className="rounded-2xl border border-[#cbe6d5] bg-[#eefaf3] px-3 py-2 text-sm text-[#1e5b3d]">{success}</p> : null}

      <button
        type="submit"
        disabled={isSaving}
        className="rounded-full bg-[#1d1a19] px-6 py-3 text-[0.72rem] font-semibold uppercase tracking-[0.18em] text-white transition hover:bg-[#332d2b] disabled:cursor-not-allowed disabled:opacity-70"
      >
        {isSaving ? "جارٍ الحفظ..." : "حفظ الرسالة"}
      </button>
    </form>
  );
}
