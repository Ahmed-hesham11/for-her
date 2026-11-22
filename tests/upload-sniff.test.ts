import test from "node:test";
import assert from "node:assert/strict";
import { sniffMedia } from "../lib/uploads";

const pad = (bytes: number[], len = 32) => Uint8Array.from([...bytes, ...new Array(Math.max(0, len - bytes.length)).fill(0)]);
const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
const ftyp = (brand: string) => pad([0, 0, 0, 0x18, ...ascii("ftyp"), ...ascii(brand)]);

test("sniffMedia recognises every supported image family by its bytes", () => {
  assert.equal(sniffMedia(pad([0xff, 0xd8, 0xff, 0xe0])), "image", "JPEG");
  assert.equal(sniffMedia(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image", "PNG");
  assert.equal(sniffMedia(pad(ascii("GIF89a"))), "image", "GIF89a");
  assert.equal(sniffMedia(pad(ascii("GIF87a"))), "image", "GIF87a");
  assert.equal(sniffMedia(pad([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBP")])), "image", "WebP");
  assert.equal(sniffMedia(ftyp("avif")), "image", "AVIF");
  assert.equal(sniffMedia(ftyp("heic")), "image", "HEIC (iPhone photos were accepted before)");
});

test("sniffMedia recognises supported video families", () => {
  assert.equal(sniffMedia(ftyp("isom")), "video", "MP4");
  assert.equal(sniffMedia(ftyp("mp42")), "video", "MP4 v2");
  assert.equal(sniffMedia(ftyp("M4V ")), "video", "M4V");
  assert.equal(sniffMedia(ftyp("qt  ")), "video", "QuickTime with ftyp");
  assert.equal(sniffMedia(pad([0, 0, 0, 8, ...ascii("moov")])), "video", "old QuickTime without ftyp");
  assert.equal(sniffMedia(pad([0x1a, 0x45, 0xdf, 0xa3])), "video", "WebM");
});

test("sniffMedia rejects anything that is not supported media, whatever it is named or declared as", () => {
  for (const [name, bytes] of Object.entries({
    svg: ascii("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"),
    html: ascii("<!doctype html><script>alert(1)</script>"),
    text: ascii("this is not an image at all"),
    php: ascii("<?php system($_GET['c']); ?>"),
    exe: [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00],
    zip: [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00],
    pdf: ascii("%PDF-1.7\n%âãÏÓ\n1 0 obj"),
    gifLookalike: ascii("GIF90a......"),
  })) assert.equal(sniffMedia(pad(bytes, 40)), null, name);
  assert.equal(sniffMedia(new Uint8Array(0)), null, "empty");
  assert.equal(sniffMedia(Uint8Array.from([0xff, 0xd8, 0xff])), null, "too short to be a real file");
});
