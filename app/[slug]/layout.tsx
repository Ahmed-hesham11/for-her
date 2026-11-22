import { notFound } from "next/navigation";
import { collectionRouteTypes } from "@/lib/collection-routes";
import { decodeParam } from "@/lib/search";

// Soft-404 fix. This segment has a loading.tsx, which is a Suspense boundary: Next sends "HTTP 200" as soon as the shell is
// flushed, so a notFound() thrown inside page.tsx comes too late and an unknown URL was answered 200 with the 404 page.
// A layout sits OUTSIDE that boundary, so the same existence check made here still produces a real 404. This does only the
// check (no data fetching, no markup); the page keeps its own notFound() as a second line of defence.
export default async function CollectionSlugLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!collectionRouteTypes[decodeParam(slug).toLowerCase()]) notFound();
  return children;
}
