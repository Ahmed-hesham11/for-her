import { DashboardSection } from "@/components/admin/dashboard-section";
import { ErrorState } from "@/components/admin/empty-state";
import { ShippingMessageForm } from "@/components/admin/shipping-message-form";
import { ShippingRatesForm } from "@/components/admin/shipping-rates-form";
import { getAdminShippingRates } from "@/lib/admin/shipping";
import { getShippingMessage } from "@/lib/store-settings";

export default async function AdminShippingPage() {
  const [{ rates, error }, message] = await Promise.all([
    getAdminShippingRates(),
    getShippingMessage().catch(() => null),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[0.7rem] uppercase tracking-[0.22em] text-[#8a7c78]">التوصيل</p>
        <h1 className="brand-serif text-[2.6rem] leading-none text-[#1d1918]">الشحن</h1>
        <p className="mt-1 text-sm text-[#8a7c78]">حدّد سعر الشحن لكل محافظة. يظهر هذا السعر للعميل تلقائيًا عند اختيار محافظته أثناء الدفع.</p>
      </div>

      <DashboardSection title="رسالة للعميل عند إدخال تفاصيل الشحن">
        {message === null ? (
          <ErrorState message="تعذّر تحميل الرسالة. تأكد من تشغيل ملف db/mariadb/003_store_settings.sql على قاعدة البيانات." />
        ) : (
          <ShippingMessageForm message={message} />
        )}
      </DashboardSection>

      {error ? (
        <ErrorState message={`تعذّر تحميل أسعار الشحن: ${error}`} />
      ) : (
        <DashboardSection title={`${rates.length} محافظة`}>
          <ShippingRatesForm rates={rates} />
        </DashboardSection>
      )}
    </div>
  );
}
