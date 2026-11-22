import { notFound } from "next/navigation";
import { getProductById } from "@/lib/storefront-data-server";

// Soft-404 fix (see app/[slug]/layout.tsx): the loading.tsx next to this layout flushes "HTTP 200" before page.tsx runs, so an
// unknown product id was answered 200. Checking here, outside the Suspense boundary, gives a real 404. getProductById is the
// same cached lookup the page uses, so a valid product costs no extra database work.
export default async function ProductLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await getProductById(id))) notFound();
  return children;
}
