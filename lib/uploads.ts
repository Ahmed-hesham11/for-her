import path from "node:path";

// Where uploaded product/category/order media lives on the server's disk.
// Must be a persistent folder on the VPS (outside the build/deploy directory,
// or it'll be wiped on redeploy). Served back through /uploads/[...path].
export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"));

// UPLOADS_READ_ONLY=true (staging pointed at a copy/read-only view of production images): uploads and file deletion are refused.
export const UPLOADS_READ_ONLY = process.env.UPLOADS_READ_ONLY === "true";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

export const UPLOAD_FOLDERS = new Set(["products", "categories", "orders"]);

export const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
};

// Bytes needed to recognise every supported file signature.
export const SNIFF_BYTES = 16;

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...Array.from(b.slice(from, to)));
// ISO-BMFF "ftyp" brands that are still pictures (AVIF, HEIF/HEIC). Every other ftyp brand is a video (mp4, m4v, mov, 3gp ...).
const IMAGE_FTYP_BRANDS = new Set(["avif", "avis", "mif1", "msf1", "heic", "heix", "heim", "heis", "hevc", "hevx"]);
// Atoms an old QuickTime .mov may begin with when it has no ftyp box.
const QUICKTIME_ATOMS = new Set(["moov", "mdat", "free", "wide", "skip", "pnot"]);

// Recognises a file by its first bytes (never by its name or declared Content-Type): "image" for JPEG/PNG/GIF/WebP/AVIF/HEIC,
// "video" for MP4/M4V/MOV/WebM, otherwise null (SVG, HTML, text, scripts and anything else are not media we accept).
export function sniffMedia(head: Uint8Array): "image" | "video" | null {
  if (head.length < 12) return null;
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image"; // JPEG
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image"; // PNG
  const magic6 = ascii(head, 0, 6);
  if (magic6 === "GIF87a" || magic6 === "GIF89a") return "image";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image";
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return "video"; // WebM / Matroska (EBML)
  const box = ascii(head, 4, 8);
  if (box === "ftyp") return IMAGE_FTYP_BRANDS.has(ascii(head, 8, 12)) ? "image" : "video";
  if (QUICKTIME_ATOMS.has(box)) return "video";
  return null;
}

// Resolves a request path under UPLOAD_DIR, or null if it would escape it.
export function resolveUploadPath(segments: string[]): string | null {
  const resolved = path.resolve(UPLOAD_DIR, ...segments);
  return resolved.startsWith(UPLOAD_DIR + path.sep) ? resolved : null;
}
