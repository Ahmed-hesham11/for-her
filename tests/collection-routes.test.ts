import test from "node:test";
import assert from "node:assert/strict";
import { categoryRouteProducts, type Category, type Product } from "../lib/storefront-data";
import { collectionRouteTypes } from "../lib/collection-routes";

const cat = (id: string, name: string, parentId: string | null = null): Category => ({ id, name, image: "", slug: name.trim().toLowerCase().replace(/\s+/g, "-"), parentId, showOnHome: false });
const prod = (id: string, category: string) => ({ id, name: id, category }) as unknown as Product;

// Mirrors the real data shape found in the imported catalogue: parent Accessories holds no product itself.
const categories = [cat("a", "Accessories"), cat("n", "Necklace", "a"), cat("r", "Ring", "a"), cat("b", "Bags", "a"), cat("s", "Shein fawry "), cat("sa", "Accessories ", "s"), cat("bag", "Bag", "s")];
const products = [prod("p1", "Necklace"), prod("p2", "ring"), prod("p3", "Accessories"), prod("p4", "Bag"), prod("p5", "Accessories "), prod("p6", "Clothes")];

test("a collection route for a parent category includes its direct children's products (and its own)", () => {
  const ids = categoryRouteProducts(products, categories, categories[0]).map((p) => p.id).sort();
  assert.deepEqual(ids, ["p1", "p2", "p3"], "Necklace + Ring (case-insensitive) + products filed directly under Accessories");
});

test("a leaf category still shows only its own products (no behaviour change)", () => {
  assert.deepEqual(categoryRouteProducts(products, categories, categories[1]).map((p) => p.id), ["p1"]);
  assert.deepEqual(categoryRouteProducts(products, categories, categories[3]).map((p) => p.id), [], "Bags has no products of its own: stays empty, the data decides");
});

test("category names that differ only by a trailing space are not merged with the parent route", () => {
  // 'Accessories ' (child of 'Shein fawry ') must not leak into the top-level /accessories page
  assert.ok(!categoryRouteProducts(products, categories, categories[0]).some((p) => p.id === "p5"));
});

test("the fixed collection routes are exactly the known set (used by the soft-404 layout)", () => {
  assert.deepEqual(Object.keys(collectionRouteTypes).sort(), ["accessories", "bags", "best-sellers", "contact-us", "jewelry", "new-arrivals", "offers", "sale"]);
  assert.equal(collectionRouteTypes["definitely-not-a-page"], undefined);
});
