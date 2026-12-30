// What a menu file may be, judged by its first bytes and not by its name.
// The dashboards do the same check first (packages/menu-upload/detect.ts); this
// one decides.

export type MenuExt = "jpg" | "png" | "webp" | "heic" | "pdf";

const TYPES: Record<MenuExt, readonly string[]> = {
  jpg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  heic: ["image/heic", "image/heif"],
  pdf: ["application/pdf"],
};
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

export function detectMenuFile(head: Uint8Array): MenuExt | null {
  const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head[0] === 0x89 && text(1, 8) === "PNG\r\n\x1a\n") return "png";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  if (text(4, 8) === "ftyp" && HEIC_BRANDS.has(text(8, 12))) return "heic";
  if (text(0, 5) === "%PDF-") return "pdf";
  return null;
}

/** The bytes, the file's ending and the type it is served as must all say the same. */
export function acceptMenuFile(head: Uint8Array, path: string, servedAs: string): "photo" | "pdf" | null {
  const found = detectMenuFile(head);
  if (!found || path.split(".").pop() !== found) return null;
  if (!TYPES[found].includes(servedAs.split(";")[0].trim().toLowerCase())) return null;
  return found === "pdf" ? "pdf" : "photo";
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PATH = new RegExp(`^(${UUID})/(new|${UUID})/${UUID}\\.(jpg|png|webp|heic|pdf)$`);

export type MenuRequest =
  | { action: "add"; path: string; name: string }
  | { action: "remove"; id: string };

export function parseMenuRequest(body: unknown, userId: string): MenuRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.action === "add" && typeof b.path === "string" && PATH.exec(b.path)?.[1] === userId) {
    return { action: "add", path: b.path, name: typeof b.name === "string" ? b.name.slice(0, 300) : "" };
  }
  if (b.action === "remove" && typeof b.id === "string" && new RegExp(`^${UUID}$`).test(b.id)) {
    return { action: "remove", id: b.id };
  }
  return null;
}

/** "bytes 0-1023/48213" gives 48213; a whole answer gives its own length. */
export function fullSize(contentRange: string | null, contentLength: string | null): number | null {
  const size = Number(contentRange?.split("/")[1] ?? contentLength);
  return Number.isSafeInteger(size) && size > 0 ? size : null;
}

const REFUSED: Record<string, [string, number]> = {
  MENU_FILES_FULL: ["too_many_files", 409],
  MENU_FILE_USED: ["already_used", 409],
  FILE_NOT_FOUND: ["not_found", 404],
  NOT_AUTHORIZED: ["not_allowed", 403],
};

export function refusal(message: string | undefined): { error: string; status: number } {
  const known = message ? REFUSED[message] : undefined;
  return known ? { error: known[0], status: known[1] } : { error: "failed", status: 500 };
}
