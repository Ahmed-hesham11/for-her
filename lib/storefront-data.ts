export type Category = {
  id: string;
  name: string;
  image: string;
  slug: string;
  parentId: string | null;
  showOnHome: boolean;
};

export type ProductColor = {
  id: string;
  name: string;
  // The color's main image — all a product card needs.
  image: string;
  // The color's additional images; only populated on the product detail page.
  gallery?: string[];
  videos?: string[];
};

export type ProductSize = { id: string; label: string };

export type Product = {
  id: string;
  name: string;
  price: number;
  originalPrice: number | null;
  image: string;
  category: string;
  description: string;
  stock: number;
  // Extra photos and videos — only populated on the product detail page.
  gallery?: string[];
  videos?: string[];
  // Present only when the product has colors / requires a size. Cards only
  // carry the light color list; sizes load on the detail page.
  colors?: ProductColor[];
  sizes?: ProductSize[];
  hasSizes?: boolean;
};

// A product's `category` field always stores the name of a leaf category
// (e.g. "Dress"), never a parent like "Clothes" — see the clothes_subcategories
// migration. So selecting a parent category with no subcategory chosen means
// "match any of its children's names", not the parent's own name. Returns
// null for "no filter" (show everything).
export function resolveCategoryProductNames(categories: Category[], categorySlug: string, subcategorySlug: string): string[] | null {
  if (!categorySlug) return null;
  const category = categories.find((item) => item.slug === categorySlug);
  if (!category) return null;

  if (subcategorySlug) {
    const subcategory = categories.find((item) => item.slug === subcategorySlug && item.parentId === category.id);
    return [(subcategory ?? category).name];
  }

  const children = categories.filter((item) => item.parentId === category.id);
  return children.length > 0 ? children.map((item) => item.name) : [category.name];
}

// Same resolution as resolveCategoryProductNames, but by category id — used to
// filter in the database. Returns null for "no filter".
export function resolveCategoryProductIds(categories: Category[], categorySlug: string, subcategorySlug: string): string[] | null {
  if (!categorySlug) return null;
  const category = categories.find((item) => item.slug === categorySlug);
  if (!category) return null;

  if (subcategorySlug) {
    const subcategory = categories.find((item) => item.slug === subcategorySlug && item.parentId === category.id);
    return [(subcategory ?? category).id];
  }

  const children = categories.filter((item) => item.parentId === category.id);
  return [category.id, ...children.map((item) => item.id)];
}

export function productMatchesNames(product: Product, names: string[] | null): boolean {
  if (!names) return true;
  return names.some((name) => name.toLowerCase() === product.category.toLowerCase());
}

// Products shown on a fixed collection route such as /accessories: the category itself plus its direct children, the same
// rule resolveCategoryProductIds uses for the /products filter. Before this, only products filed directly under the parent
// matched, so a parent whose products all sit in sub-categories (Accessories -> Necklace, Ring, ...) showed an empty page.
export function categoryRouteProducts(products: Product[], categories: Category[], category: Category): Product[] {
  const names = new Set([category.name, ...categories.filter((item) => item.parentId === category.id).map((item) => item.name)].map((name) => name.toLowerCase()));
  return products.filter((product) => names.has(product.category.toLowerCase()));
}

export const navItems = [
  "Home",
  "Categories",
  "Offers",
  "Contact Us",
];

export const promoCards = [
  { title: "New Arrivals", subtitle: "Fresh styles just for you", accent: "#f3e3dc" },
  { title: "Special Offer", subtitle: "Up to 30% OFF", accent: "#f4dfe0" },
  { title: "Gift for Her", subtitle: "The perfect gift for every moment", accent: "#f5e9e1" },
];

export const footerColumns = {
  shop: ["Jewelry", "Accessories", "Bags", "New Arrivals", "Best Sellers", "Sale"],
  customer: ["Shipping & Delivery", "Returns & Exchanges", "FAQ", "Size Guide", "Contact Us"],
  info: ["About", "Our Stores", "Privacy Policy", "Terms & Conditions"],
};

