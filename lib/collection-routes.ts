// The fixed top-level collection routes served by app/[slug]/page.tsx. Shared with app/[slug]/layout.tsx, which uses it to
// answer unknown slugs with a real HTTP 404 (see that file).
export const collectionRouteTypes: Record<string, "category" | "collection" | "info"> = {
  jewelry: "category",
  accessories: "category",
  bags: "category",
  "new-arrivals": "collection",
  "best-sellers": "collection",
  offers: "collection",
  sale: "collection",
  "contact-us": "info",
};
