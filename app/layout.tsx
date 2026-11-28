import type { Metadata } from "next";
import localFont from "next/font/local";
import { AuthProvider } from "@/components/auth-provider";
import { CartProvider } from "@/components/cart-provider";
import { CartToast } from "@/components/cart-toast";
import { MetaPixelScript } from "@/components/meta-pixel-script";
import { MetaPixelTracker } from "@/components/meta-pixel";
import { LocaleProvider } from "@/components/locale-provider";
import { WishlistProvider } from "@/components/wishlist-provider";
import { getLocale } from "@/lib/i18n/get-locale";
import { SOCIAL_LINKS } from "@/lib/social-links";
import { getSiteUrl, SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE } from "@/lib/site";
import "./globals.css";

// The font files live in app/fonts (not next/font/google) so a build never
// depends on reaching Google Fonts — that failed a production deploy.
const manrope = localFont({
  src: "./fonts/manrope-latin-wght-normal.woff2",
  variable: "--font-sans",
  weight: "200 800",
});

const cormorant = localFont({
  src: "./fonts/cormorant-garamond-latin-wght-normal.woff2",
  variable: "--font-serif",
  weight: "300 700",
  adjustFontFallback: "Times New Roman",
});

// Cormorant/Manrope have no Arabic glyphs, so RTL falls back to Cairo instead
// of an unstyled system serif — see the [dir="rtl"] override in globals.css.
// Cairo comes as two files. The Arabic one is limited to Arabic characters and
// has no generated fallback face, so Latin text moves on to the second one.
const cairoArabic = localFont({
  src: "./fonts/cairo-arabic-wght-normal.woff2",
  variable: "--font-arabic",
  weight: "200 1000",
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1" }],
});

const cairoLatin = localFont({
  src: "./fonts/cairo-latin-wght-normal.woff2",
  variable: "--font-arabic-latin",
  weight: "200 1000",
});

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: { default: `${SITE_NAME} | ${SITE_TAGLINE}`, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: `${SITE_NAME} | ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
  },
  twitter: { card: "summary_large_image", title: `${SITE_NAME} | ${SITE_TAGLINE}`, description: SITE_DESCRIPTION },
};

// Tells Google the site's name and canonical URL so a search for the brand
// name shows "FOR HER" with the right link.
const siteJsonLd = JSON.stringify([
  { "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, alternateName: ["For Her", "فور هير"], url: getSiteUrl() },
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: getSiteUrl(),
    logo: `${getSiteUrl()}/icon`,
    sameAs: SOCIAL_LINKS.filter((social) => social.label !== "WhatsApp").map((social) => social.href.split("?")[0]),
  },
]);

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();

  return (
    <html lang={locale} dir={locale === "ar" ? "rtl" : "ltr"} className={`${manrope.variable} ${cormorant.variable} ${cairoArabic.variable} ${cairoLatin.variable}`}>
      <body>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: siteJsonLd }} />
        <MetaPixelScript />
        <MetaPixelTracker />
        <LocaleProvider initialLocale={locale}>
          <AuthProvider>
            <CartProvider>
              <WishlistProvider>{children}</WishlistProvider>
              <CartToast />
            </CartProvider>
          </AuthProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
