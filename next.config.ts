import type { NextConfig } from "next";

// Media uploaded from the admin is stored on this server and served from
// /uploads on the site's own domain — allow-list it for next/image.
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ? new URL(process.env.NEXT_PUBLIC_SITE_URL) : undefined;

const nextConfig: NextConfig = {
  devIndicators: false,
  // Account/checkout pages are per-user and must never be indexed. A header
  // covers them all, including client-component pages that can't export metadata.
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
    return ["cart", "checkout", "account", "orders", "wishlist", "login", "register"].flatMap((route) => [
      { source: `/${route}`, headers: noindex },
      { source: `/${route}/:path*`, headers: noindex },
    ]).concat([{ source: "/admin/:path*", headers: noindex }]);
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      ...(siteUrl
        ? [{ protocol: siteUrl.protocol.replace(":", "") as "http" | "https", hostname: siteUrl.hostname, ...(siteUrl.port ? { port: siteUrl.port } : {}) }]
        : []),
    ],
  },
};

export default nextConfig;
