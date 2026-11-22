import { notFound } from "next/navigation";
import { decodeParam } from "@/lib/search";
import { getCategories } from "@/lib/storefront-data-server";

// Soft-404 fix (see app/[slug]/layout.tsx): same parent/child check the page makes, done outside the loading.tsx boundary.
export default async function SubcategoryLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string; subSlug: string }> }) {
  const { slug, subSlug } = await params;
  const categories = await getCategories();
  const parent = categories.find((item) => item.slug === decodeParam(slug).toLowerCase());
  if (!parent || !categories.some((item) => item.slug === decodeParam(subSlug).toLowerCase() && item.parentId === parent.id)) notFound();
  return children;
}
