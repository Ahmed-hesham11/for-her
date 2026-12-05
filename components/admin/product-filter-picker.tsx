"use client";

import { useEffect, useRef, useState } from "react";
import type { ProductImageOption } from "@/lib/admin/products";
import { matchesSearch } from "@/lib/search";

// Its own product field, separate from the order-number/customer search.
// Type part of a product name to narrow the list, then either click a product
// (exact filter) or press Enter / the "search for" row to match that text
// against the product names written on the order lines (finds custom items
// too). "كل المنتجات" clears. A native <select> can't be searched.
export function ProductFilterPicker({ products, value, text, onChange }: { products: ProductImageOption[]; value: string; text: string; onChange: (id: string, text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const selected = products.find((product) => product.id === value) ?? null;
  const visible = products.filter((product) => matchesSearch(query, product.name));

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  function choose(id: string) {
    onChange(id, "");
    setOpen(false);
    setQuery("");
  }

  function searchText() {
    const trimmed = query.trim();
    if (!trimmed) return;
    onChange("", trimmed);
    setOpen(false);
    setQuery("");
  }

  return (
    <div ref={containerRef} className="relative w-full sm:w-56">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center gap-2 rounded-full border border-[#e4d4cd] bg-white px-4 py-2 text-sm outline-none focus:border-[#c8a78f]"
      >
        <span className="flex-1 truncate text-right text-[#2f2725]">{selected ? selected.name : text ? `بحث: ${text}` : "كل المنتجات"}</span>
        <span className="text-[0.6rem] text-[#8a7c78]">▾</span>
      </button>

      {open ? (
        <div className="absolute z-20 mt-1 max-h-72 w-full min-w-[16rem] overflow-y-auto rounded-[14px] border border-[#e4d4cd] bg-white shadow-[0_12px_30px_rgba(64,39,31,0.12)]">
          <div className="sticky top-0 border-b border-[#f0e5df] bg-white p-2">
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  searchText();
                }
              }}
              placeholder="اكتب اسم المنتج..."
              className="w-full rounded-full border border-[#e4d4cd] bg-white px-3 py-1.5 text-sm outline-none placeholder:text-[#a89690] focus:border-[#c8a78f]"
            />
          </div>
          {query.trim() ? (
            <button type="button" onClick={searchText} className="block w-full border-b border-[#f0e5df] bg-[#fbf8f5] px-3 py-2 text-right text-sm font-medium text-[#1d1a19] transition hover:bg-[#f2e7df]">
              بحث عن «{query.trim()}» في أسماء المنتجات بالطلبات
            </button>
          ) : null}
          <button type="button" onClick={() => choose("")} className={`block w-full px-3 py-2 text-right text-sm transition hover:bg-[#f7f1ee] ${value === "" && !text ? "bg-[#f2e7df]" : ""}`}>
            كل المنتجات
          </button>
          {visible.length === 0 ? <p className="px-3 py-4 text-center text-sm text-[#8a7c78]">لا توجد نتائج</p> : null}
          {visible.map((product) => (
            <button
              key={product.id}
              type="button"
              onClick={() => choose(product.id)}
              className={`flex w-full items-center gap-2 px-3 py-2 text-right text-sm text-[#2b201d] transition hover:bg-[#f7f1ee] ${product.id === value ? "bg-[#f2e7df]" : ""}`}
            >
              <span className="h-8 w-8 shrink-0 overflow-hidden rounded-[6px] bg-[#f1e7e0]">
                {product.image_url ? (
                  // Product images can come from any host, not just the allow-listed next/image hosts.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={product.image_url} alt="" loading="lazy" className="h-full w-full object-cover" />
                ) : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{product.name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
