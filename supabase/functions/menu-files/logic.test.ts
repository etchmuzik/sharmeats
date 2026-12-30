import { assertEquals } from "jsr:@std/assert@1";
import { acceptMenuFile, detectMenuFile, fullSize, parseMenuRequest, refusal } from "./logic.ts";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p));
const jpg = bytes([0xff, 0xd8, 0xff, 0xe0], "....JFIF");
const png = bytes([0x89], "PNG\r\n\x1a\n....");
const webp = bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 ");
const heic = bytes([0, 0, 0, 24], "ftypheic....");
const pdf = bytes("%PDF-1.7\n");

Deno.test("knows a menu file by its bytes", () => {
  assertEquals([jpg, png, webp, heic, pdf].map(detectMenuFile), ["jpg", "png", "webp", "heic", "pdf"]);
  for (const other of [bytes("<html><script>"), bytes("<svg xmlns="), bytes("PK\x03\x04"), bytes([0, 0, 0, 24], "ftypmp42"), new Uint8Array()]) {
    assertEquals(detectMenuFile(other), null);
  }
});

Deno.test("refuses a file whose name or type says something else", () => {
  assertEquals(acceptMenuFile(jpg, "a/b/c.jpg", "image/jpeg"), "photo");
  assertEquals(acceptMenuFile(pdf, "a/b/c.pdf", "application/pdf; charset=binary"), "pdf");
  assertEquals(acceptMenuFile(heic, "a/b/c.heic", "image/heif"), "photo");
  assertEquals(acceptMenuFile(bytes("<html>"), "a/b/c.pdf", "application/pdf"), null);
  assertEquals(acceptMenuFile(pdf, "a/b/c.jpg", "image/jpeg"), null);
  assertEquals(acceptMenuFile(jpg, "a/b/c.jpg", "text/html"), null);
});

const me = "0e9d5f0a-0000-4000-8000-000000000001";
const other = "0e9d5f0a-0000-4000-8000-000000000002";

Deno.test("takes only the caller's own paths", () => {
  const path = `${me}/new/${other}.pdf`;
  assertEquals(parseMenuRequest({ action: "add", path, name: "Menu.pdf" }, me), { action: "add", path, name: "Menu.pdf" });
  assertEquals(parseMenuRequest({ action: "add", path }, me), { action: "add", path, name: "" });
  assertEquals(parseMenuRequest({ action: "add", path }, other), null);
  assertEquals(parseMenuRequest({ action: "add", path: `${me}/../${other}/x.pdf` }, me), null);
  assertEquals(parseMenuRequest({ action: "add", path: `${path}?x=1` }, me), null);
  assertEquals(parseMenuRequest({ action: "remove", id: other }, me), { action: "remove", id: other });
  assertEquals(parseMenuRequest({ action: "remove", id: "1 or 1=1" }, me), null);
  for (const bad of [null, "add", [], { action: "list" }]) assertEquals(parseMenuRequest(bad, me), null);
});

Deno.test("reads the full size and explains a refusal", () => {
  assertEquals(fullSize("bytes 0-1023/48213", "1024"), 48213);
  assertEquals(fullSize(null, "300"), 300);
  assertEquals(fullSize("bytes 0-1023/*", "1024"), null);
  assertEquals(fullSize(null, null), null);
  assertEquals(refusal("MENU_FILES_FULL"), { error: "too_many_files", status: 409 });
  assertEquals(refusal("some database detail"), { error: "failed", status: 500 });
});
