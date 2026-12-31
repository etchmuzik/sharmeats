// Where every catalog photo lives in the media bucket. One rule, so the bucket reads
// like the catalog itself (docs/S3-MEDIA.md):
//
//   places/<restaurant-slug>/menu/<section>/images/<item>-<item id8>-<upload id>.<ext>
//   places/<restaurant-slug>/brand/logo/logo-<upload id>.<ext>
//   places/<restaurant-slug>/brand/cover/cover-<upload id>.<ext>
//   uploads/<kind>/<target id>/<upload id>.<ext>   <- staging, emptied by S3 after a day
//
// Every final object gets a fresh upload id, so a replaced photo is a new URL and a
// year-long immutable cache can never show the old one.

export const IMAGE_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;
export type ImageType = keyof typeof IMAGE_EXTENSIONS;

export const TARGET_KINDS = ["menu_item_image", "place_logo", "place_cover"] as const;
export type TargetKind = typeof TARGET_KINDS[number];

export const UPLOAD_ID_PATTERN = /^[a-z0-9]{10}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isImageType(value: unknown): value is ImageType {
  return typeof value === "string" && Object.hasOwn(IMAGE_EXTENSIONS, value);
}

export function isTargetKind(value: unknown): value is TargetKind {
  return typeof value === "string" && (TARGET_KINDS as readonly string[]).includes(value);
}

/** "Starters & Mezze" -> "starters-mezze". Non-Latin text drops out (callers fall back to ids). */
export function slugify(input: string | null | undefined, max = 60): string {
  return String(input ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

/** First 8 hex characters of a uuid: enough to tell two same-named items apart. */
export function shortId(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toLowerCase();
}

export interface PlaceContext {
  placeId: string;
  placeSlug: string | null;
}

export interface MenuItemContext extends PlaceContext {
  itemId: string;
  itemName: string | null;
  sectionId: string | null;
  sectionName: string | null;
}

export type TargetContext =
  | ({ kind: "menu_item_image" } & MenuItemContext)
  | ({ kind: "place_logo" | "place_cover" } & PlaceContext);

function placeFolder(ctx: PlaceContext): string {
  const slug = (ctx.placeSlug ?? "").trim();
  if (SLUG_PATTERN.test(slug)) return slug;
  return slugify(slug) || `place-${shortId(ctx.placeId)}`;
}

export function stagingKey(kind: TargetKind, targetId: string, uploadId: string, type: ImageType): string {
  return `uploads/${kind}/${targetId.toLowerCase()}/${uploadId}.${IMAGE_EXTENSIONS[type]}`;
}

export function finalKey(ctx: TargetContext, uploadId: string, type: ImageType): string {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw new Error("invalid upload id");
  const ext = IMAGE_EXTENSIONS[type];
  const place = `places/${placeFolder(ctx)}`;
  switch (ctx.kind) {
    case "menu_item_image": {
      const section = slugify(ctx.sectionName) || (ctx.sectionId ? `section-${shortId(ctx.sectionId)}` : "unsorted");
      const item = slugify(ctx.itemName, 50) || "item";
      return `${place}/menu/${section}/images/${item}-${shortId(ctx.itemId)}-${uploadId}.${ext}`;
    }
    case "place_logo":
      return `${place}/brand/logo/logo-${uploadId}.${ext}`;
    case "place_cover":
      return `${place}/brand/cover/cover-${uploadId}.${ext}`;
  }
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** 10 random [a-z0-9] characters (about 51 bits), without modulo bias. */
export function newUploadId(): string {
  let out = "";
  while (out.length < 10) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 252 && out.length < 10) out += ALPHABET[byte % 36];
    }
  }
  return out;
}

/** What the first bytes really are, whatever the uploader claimed. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 &&
    at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
  ) return "image/png";
  if (
    bytes.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) return "image/webp";
  return null;
}
