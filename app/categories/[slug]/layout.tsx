import { notFound } from "next/navigation";
import { decodeParam } from "@/lib/search";
import { getCategories } from "@/lib/storefront-data-server";

// Soft-404 fix (see app/[slug]/layout.tsx): an unknown category used to be answered "200" because of the loading.tsx
// Suspense boundary. The same lookup the page makes (cached) is done here, outside that boundary, to give a real 404.
export default async function CategorySlugLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const normalized = decodeParam(slug).toLowerCase();
  if (!(await getCategories()).some((item) => item.slug === normalized)) notFound();
  return children;
}
