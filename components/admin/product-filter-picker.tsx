"use client";

import { useEffect, useRef, useState } from "react";
import type { ProductOption } from "@/lib/admin/products";
import { matchesSearch } from "@/lib/search";

// Filter-bar dropdown: type part of a product name to narrow the list, click
// one to filter by it, or pick "كل المنتجات" to clear. A native <select> can't
// be searched, and there can be hundreds of products.
export function ProductFilterPicker({ products, value, onChange }: { products: ProductOption[]; value: string; onChange: (id: string) => void }) {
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
    onChange(id);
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
        <span className="flex-1 truncate text-right text-[#2f2725]">{selected ? selected.name : "كل المنتجات"}</span>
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
              placeholder="اكتب اسم المنتج..."
              className="w-full rounded-full border border-[#e4d4cd] bg-white px-3 py-1.5 text-sm outline-none placeholder:text-[#a89690] focus:border-[#c8a78f]"
            />
          </div>
          <button type="button" onClick={() => choose("")} className={`block w-full px-3 py-2 text-right text-sm transition hover:bg-[#f7f1ee] ${value === "" ? "bg-[#f2e7df]" : ""}`}>
            كل المنتجات
          </button>
          {visible.length === 0 ? <p className="px-3 py-4 text-center text-sm text-[#8a7c78]">لا توجد نتائج</p> : null}
          {visible.map((product) => (
            <button
              key={product.id}
              type="button"
              onClick={() => choose(product.id)}
              className={`block w-full truncate px-3 py-2 text-right text-sm text-[#2b201d] transition hover:bg-[#f7f1ee] ${product.id === value ? "bg-[#f2e7df]" : ""}`}
            >
              {product.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
