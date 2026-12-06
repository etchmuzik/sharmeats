// Run: deno test supabase/functions/media-upload/
import { assert, assertEquals, assertMatch, assertThrows } from "jsr:@std/assert@1";
import { finalKey, newUploadId, slugify, sniffImageType, stagingKey, UPLOAD_ID_PATTERN } from "./keys.ts";

const PLACE = "7d3c1a2b-0000-4000-8000-000000000001";
const ITEM = "290b5cd0-26e3-49b4-85e3-8bf33e726c6f";
const SECTION = "2f0ffbd0-7458-4d95-87eb-5bf1ca1c248e";

Deno.test("menu photos follow place / menu / section / images", () => {
  assertEquals(
    finalKey({
      kind: "menu_item_image",
      placeId: PLACE,
      placeSlug: "sanafir-seafood-restaurant",
      itemId: ITEM,
      itemName: "Calamari Fritti",
      sectionId: SECTION,
      sectionName: "Starters & Mezze",
    }, "k7x2q9ab3d", "image/webp"),
    "places/sanafir-seafood-restaurant/menu/starters-mezze/images/calamari-fritti-290b5cd0-k7x2q9ab3d.webp",
  );
  assertEquals(
    finalKey({
      kind: "menu_item_image",
      placeId: PLACE,
      placeSlug: "sanafir-seafood-restaurant",
      itemId: "3f9a1c2e-1111-4222-8333-444455556666",
      itemName: "Grilled Sea Bass",
      sectionId: SECTION,
      sectionName: "Main",
    }, "a1b2c3d4e5", "image/jpeg"),
    "places/sanafir-seafood-restaurant/menu/main/images/grilled-sea-bass-3f9a1c2e-a1b2c3d4e5.jpg",
  );
});

Deno.test("Arabic-only names fall back to ids, never to an empty segment", () => {
  assertEquals(
    finalKey({
      kind: "menu_item_image",
      placeId: PLACE,
      placeSlug: "koshary-zaman",
      itemId: "9f8e7d6c-1111-4222-8333-444455556666",
      itemName: "كشري",
      sectionId: "1a2b3c4d-1111-4222-8333-444455556666",
      sectionName: "مشويات",
    }, "zz9zz9zz9z", "image/png"),
    "places/koshary-zaman/menu/section-1a2b3c4d/images/item-9f8e7d6c-zz9zz9zz9z.png",
  );
});

Deno.test("an unusable slug is cleaned, or replaced by the place id", () => {
  const base = { kind: "place_logo" as const, placeId: PLACE };
  assertEquals(finalKey({ ...base, placeSlug: "Casa Mia!" }, "abcdefghij", "image/png"), "places/casa-mia/brand/logo/logo-abcdefghij.png");
  assertEquals(finalKey({ ...base, placeSlug: "../../etc" }, "abcdefghij", "image/png"), "places/etc/brand/logo/logo-abcdefghij.png");
  assertEquals(finalKey({ ...base, placeSlug: null }, "abcdefghij", "image/png"), "places/place-7d3c1a2b/brand/logo/logo-abcdefghij.png");
});

Deno.test("logo and cover live under brand/", () => {
  const ctx = { placeId: PLACE, placeSlug: "casa-mia" };
  assertEquals(finalKey({ kind: "place_logo", ...ctx }, "abcdefghij", "image/webp"), "places/casa-mia/brand/logo/logo-abcdefghij.webp");
  assertEquals(finalKey({ kind: "place_cover", ...ctx }, "abcdefghij", "image/jpeg"), "places/casa-mia/brand/cover/cover-abcdefghij.jpg");
});

Deno.test("staging keys are bound to the target", () => {
  assertEquals(stagingKey("menu_item_image", ITEM.toUpperCase(), "k7x2q9ab3d", "image/webp"), `uploads/menu_item_image/${ITEM}/k7x2q9ab3d.webp`);
});

Deno.test("a malformed upload id never reaches a key", () => {
  assertThrows(() => finalKey({ kind: "place_logo", placeId: PLACE, placeSlug: "x" }, "../evil", "image/png"));
});

Deno.test("slugify", () => {
  assertEquals(slugify("Café Crème Brûlée"), "cafe-creme-brulee");
  assertEquals(slugify("Koshary Zaman (كشري زمان)"), "koshary-zaman");
  assertEquals(slugify("a".repeat(80)).length, 60);
  assertEquals(slugify(null), "");
});

Deno.test("upload ids are 10 lowercase alphanumerics and do not repeat", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newUploadId()));
  assertEquals(ids.size, 500);
  for (const id of ids) assertMatch(id, UPLOAD_ID_PATTERN);
});

Deno.test("sniffing reads the bytes, not the label", () => {
  assertEquals(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])), "image/jpeg");
  assertEquals(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), "image/png");
  assertEquals(sniffImageType(new TextEncoder().encode("RIFF\x10\x00\x00\x00WEBPVP8 ")), "image/webp");
  assertEquals(sniffImageType(new TextEncoder().encode("<html><script>")), null);
  assertEquals(sniffImageType(new TextEncoder().encode("<svg xmlns=")), null);
  assert(sniffImageType(new Uint8Array([0xff, 0xd8])) === null);
});
