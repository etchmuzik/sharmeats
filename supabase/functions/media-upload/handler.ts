// media-upload: catalog photos into the S3 media bucket, filed the way the catalog
// is organised (places/<restaurant>/menu/<section>/images/..., see docs/S3-MEDIA.md).
//
// Two calls per photo:
//   presign  checks the caller may change the target and returns a 5-minute PUT URL
//            into uploads/ (staging, which an S3 lifecycle rule empties after a day).
//   confirm  checks again, proves the bytes really are a JPEG/PNG/WebP under the size
//            cap (by reading them, not trusting the label), copies them to their final
//            key, deletes the staging copy and points the row at the new public URL.
// The AWS keys never leave this function, and nothing unvalidated reaches places/.
//
// Who may change a target is Postgres's answer, asked with the caller's own JWT:
// auth_role() = 'admin', or is_merchant_manager(restaurant). That is the same
// owner/manager rule the guard triggers enforce on menu_items and restaurants. Covers
// are admin-only because only admins can write restaurants.cover_image today (there is
// no client column grant). The row update itself runs with the service role, after
// that check.

import { type AwsCredentials, encodePath, presignUrl, signRequest } from "./sigv4.ts";
import {
  finalKey,
  type ImageType,
  isImageType,
  isTargetKind,
  newUploadId,
  sniffImageType,
  stagingKey,
  type TargetContext,
  type TargetKind,
  UPLOAD_ID_PATTERN,
  UUID_PATTERN,
} from "./keys.ts";

export interface MediaUploadDeps {
  getEnv: (name: string) => string | undefined;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => Date;
  newUploadId?: () => string;
  log?: (line: string) => void;
}

const REQUIRED_SETTINGS = [
  "S3_MEDIA_BUCKET",
  "S3_MEDIA_REGION",
  "S3_MEDIA_ACCESS_KEY_ID",
  "S3_MEDIA_SECRET_ACCESS_KEY",
  "MEDIA_PUBLIC_BASE_URL",
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

const DEFAULT_ORIGINS = ["https://merchant.sharmeats.online", "https://admin.sharmeats.online"];
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const PRESIGN_SECONDS = 300;
/** Every final key is unique per upload, so objects never change and can cache for a year. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** Which column each kind of photo fills. */
const TARGET_COLUMN: Record<TargetKind, { table: "menu_items" | "restaurants"; column: string }> = {
  menu_item_image: { table: "menu_items", column: "image" },
  place_logo: { table: "restaurants", column: "logo_url" },
  place_cover: { table: "restaurants", column: "cover_image" },
};

interface Config {
  bucket: string;
  region: string;
  host: string;
  credentials: AwsCredentials;
  publicBaseUrl: string;
  maxBytes: number;
  supabaseUrl: string;
  anonKey: string;
  serviceKey: string;
}

interface Target {
  kind: TargetKind;
  id: string;
}

interface UploadRequest {
  action: "presign" | "confirm";
  target: Target;
  contentType: ImageType;
  bytes?: number;
  uploadId?: string;
}

export interface PresignResponse {
  uploadId: string;
  upload: { url: string; method: "PUT"; headers: { "Content-Type": ImageType } };
  expiresAt: string;
  maxBytes: number;
}

export interface ConfirmResponse {
  url: string;
  key: string;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function readConfig(getEnv: MediaUploadDeps["getEnv"]): { config: Config } | { problem: string } {
  const value = (name: string) => getEnv(name)?.trim() ?? "";
  const missing = REQUIRED_SETTINGS.filter((name) => !value(name));
  if (missing.length > 0) return { problem: `missing settings ${missing.join(", ")}` };

  const bucket = value("S3_MEDIA_BUCKET");
  const region = value("S3_MEDIA_REGION");
  const publicBaseUrl = value("MEDIA_PUBLIC_BASE_URL").replace(/\/+$/, "");
  const maxRaw = value("MEDIA_MAX_BYTES");
  const maxBytes = maxRaw ? Number(maxRaw) : DEFAULT_MAX_BYTES;
  const invalid: string[] = [];
  // No dots: a dotted bucket name breaks TLS on the virtual-hosted endpoint.
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) invalid.push("S3_MEDIA_BUCKET");
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) invalid.push("S3_MEDIA_REGION");
  if (!/^https:\/\/[^/\s]+(\/\S*)?$/.test(publicBaseUrl)) invalid.push("MEDIA_PUBLIC_BASE_URL");
  if (!Number.isInteger(maxBytes) || maxBytes <= 0 || maxBytes > 25 * 1024 * 1024) invalid.push("MEDIA_MAX_BYTES");
  if (invalid.length > 0) return { problem: `invalid settings ${invalid.join(", ")}` };

  const sessionToken = value("S3_MEDIA_SESSION_TOKEN");
  return {
    config: {
      bucket,
      region,
      host: `${bucket}.s3.${region}.amazonaws.com`,
      credentials: {
        accessKeyId: value("S3_MEDIA_ACCESS_KEY_ID"),
        secretAccessKey: value("S3_MEDIA_SECRET_ACCESS_KEY"),
        ...(sessionToken ? { sessionToken } : {}),
      },
      publicBaseUrl,
      maxBytes,
      supabaseUrl: value("SUPABASE_URL").replace(/\/+$/, ""),
      anonKey: value("SUPABASE_ANON_KEY"),
      serviceKey: value("SUPABASE_SERVICE_ROLE_KEY"),
    },
  };
}

function corsHeaders(req: Request, getEnv: MediaUploadDeps["getEnv"]): Record<string, string> {
  const raw = getEnv("MEDIA_ALLOWED_ORIGINS")?.trim();
  const allowed = raw ? raw.split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean) : DEFAULT_ORIGINS;
  const origin = req.headers.get("origin");
  if (!origin || !allowed.includes(origin)) return { vary: "Origin" };
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors } });
}

function bearer(req: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}

/** Strip anything secret-shaped before a line reaches the function log. */
function redact(text: string): string {
  return text.replace(/(X-Amz-[A-Za-z-]+=)[^&\s]+/g, "$1[redacted]").replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 200);
}

function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(mb) ? String(mb) : mb.toFixed(1);
}

async function readBody(req: Request): Promise<UploadRequest> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "bad_request", "Send a JSON body.");
  }
  if (!raw || typeof raw !== "object") throw new HttpError(400, "bad_request", "Send a JSON object.");
  const body = raw as Record<string, unknown>;
  if (body.action !== "presign" && body.action !== "confirm") {
    throw new HttpError(400, "bad_request", 'action must be "presign" or "confirm".');
  }
  const target = body.target as Record<string, unknown> | null | undefined;
  if (!target || !isTargetKind(target.kind) || typeof target.id !== "string" || !UUID_PATTERN.test(target.id)) {
    throw new HttpError(400, "bad_request", "target needs a kind (menu_item_image, place_logo or place_cover) and a uuid id.");
  }
  if (!isImageType(body.contentType)) {
    throw new HttpError(415, "unsupported_type", "Use a JPEG, PNG or WebP image.");
  }
  return {
    action: body.action,
    target: { kind: target.kind, id: target.id.toLowerCase() },
    contentType: body.contentType,
    bytes: typeof body.bytes === "number" ? body.bytes : undefined,
    uploadId: typeof body.uploadId === "string" ? body.uploadId : undefined,
  };
}

interface MenuItemRow {
  id: string;
  name: string | null;
  restaurant_id: string;
  section: { id: string; name: string | null } | null;
  restaurant: { id: string; slug: string | null } | null;
}

interface RestaurantRow {
  id: string;
  slug: string | null;
}

class Session {
  constructor(
    readonly deps: MediaUploadDeps,
    readonly cfg: Config,
    private readonly jwt: string,
    readonly log: (line: string) => void,
  ) {}

  now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** The caller's user id, for object metadata only. Authority never comes from here. */
  uploader(): string {
    try {
      const payload = this.jwt.split(".")[1] ?? "";
      const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
      return typeof claims.sub === "string" && UUID_PATTERN.test(claims.sub) ? claims.sub : "unknown";
    } catch {
      return "unknown";
    }
  }

  /** An RPC as the caller: PostgREST verifies the JWT, Postgres answers. */
  private async rpcAsCaller<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const res = await this.deps.fetch(`${this.cfg.supabaseUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: this.cfg.anonKey, authorization: `Bearer ${this.jwt}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    if (res.status === 401) {
      await res.body?.cancel();
      throw new HttpError(401, "unauthenticated", "Your session has expired. Sign in again.");
    }
    if (!res.ok) {
      await res.body?.cancel();
      this.log(`media-upload: rpc ${name} ${res.status}`);
      throw new HttpError(502, "database_error", "Could not check your access. Try again.");
    }
    return await res.json() as T;
  }

  private serviceHeaders(): Record<string, string> {
    return {
      apikey: this.cfg.serviceKey,
      authorization: `Bearer ${this.cfg.serviceKey}`,
      "content-type": "application/json",
    };
  }

  private async serviceGet<T>(path: string): Promise<T> {
    const res = await this.deps.fetch(`${this.cfg.supabaseUrl}/rest/v1/${path}`, { headers: this.serviceHeaders() });
    if (!res.ok) {
      await res.body?.cancel();
      this.log(`media-upload: lookup ${path.split("?")[0]} ${res.status}`);
      throw new HttpError(502, "database_error", "Could not load that item. Try again.");
    }
    return await res.json() as T;
  }

  private async loadTarget(target: Target): Promise<TargetContext> {
    if (target.kind === "menu_item_image") {
      const rows = await this.serviceGet<MenuItemRow[]>(
        `menu_items?id=eq.${target.id}&select=id,name,restaurant_id,section:menu_sections(id,name),restaurant:restaurants(id,slug)`,
      );
      const row = rows[0];
      if (!row) throw new HttpError(404, "target_not_found", "That menu item no longer exists.");
      return {
        kind: "menu_item_image",
        placeId: row.restaurant_id,
        placeSlug: row.restaurant?.slug ?? null,
        itemId: row.id,
        itemName: row.name,
        sectionId: row.section?.id ?? null,
        sectionName: row.section?.name ?? null,
      };
    }
    const rows = await this.serviceGet<RestaurantRow[]>(`restaurants?id=eq.${target.id}&select=id,slug`);
    const row = rows[0];
    if (!row) throw new HttpError(404, "target_not_found", "That restaurant no longer exists.");
    return { kind: target.kind, placeId: row.id, placeSlug: row.slug };
  }

  /** May this caller change this target? Throws 401/403/404, or returns where it files. */
  async authorize(target: Target): Promise<TargetContext> {
    const role = await this.rpcAsCaller<string | null>("auth_role", {});
    const ctx = await this.loadTarget(target);
    if (role === "admin") return ctx;
    if (target.kind === "place_cover") {
      throw new HttpError(403, "forbidden", "Only an admin can change the cover photo.");
    }
    const manager = await this.rpcAsCaller<boolean>("is_merchant_manager", { p_restaurant_id: ctx.placeId });
    if (manager !== true) {
      throw new HttpError(403, "forbidden", "Only the restaurant's owner or a manager can change its photos.");
    }
    return ctx;
  }

  async s3(
    method: string,
    key: string,
    headers: Record<string, string> = {},
    unsigned: Record<string, string> = {},
  ): Promise<Response> {
    const signed = await signRequest({
      credentials: this.cfg.credentials,
      region: this.cfg.region,
      host: this.cfg.host,
      method,
      path: `/${key}`,
      now: this.now(),
      headers,
    });
    const { host: _host, ...send } = signed; // fetch sets Host from the URL
    return await this.deps.fetch(`https://${this.cfg.host}${encodePath(`/${key}`)}`, {
      method,
      headers: { ...send, ...unsigned },
    });
  }

  /** Best effort: the lifecycle rule removes staging leftovers anyway. */
  async discard(key: string): Promise<void> {
    try {
      const res = await this.s3("DELETE", key);
      await res.body?.cancel();
      if (!res.ok) this.log(`media-upload: staging delete ${res.status}`);
    } catch (err) {
      this.log(`media-upload: staging delete failed ${redact(err instanceof Error ? err.message : String(err))}`);
    }
  }

  async attach(target: Target, url: string): Promise<void> {
    const { table, column } = TARGET_COLUMN[target.kind];
    const res = await this.deps.fetch(`${this.cfg.supabaseUrl}/rest/v1/${table}?id=eq.${target.id}`, {
      method: "PATCH",
      headers: { ...this.serviceHeaders(), prefer: "return=minimal" },
      body: JSON.stringify({ [column]: url }),
    });
    await res.body?.cancel();
    if (!res.ok) {
      this.log(`media-upload: attach ${table}.${column} ${res.status}`);
      throw new HttpError(502, "database_error", "The photo was saved but could not be linked. Try again.");
    }
  }
}

async function presign(s: Session, req: UploadRequest): Promise<PresignResponse> {
  const bytes = req.bytes;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0) {
    throw new HttpError(400, "bad_request", "bytes must be the file size.");
  }
  if (bytes > s.cfg.maxBytes) {
    throw new HttpError(413, "too_large", `Choose an image smaller than ${megabytes(s.cfg.maxBytes)} MB.`);
  }
  await s.authorize(req.target);
  const uploadId = (s.deps.newUploadId ?? newUploadId)();
  const now = s.now();
  const url = await presignUrl({
    credentials: s.cfg.credentials,
    region: s.cfg.region,
    host: s.cfg.host,
    method: "PUT",
    path: `/${stagingKey(req.target.kind, req.target.id, uploadId, req.contentType)}`,
    expiresInSeconds: PRESIGN_SECONDS,
    now,
    headers: { "content-type": req.contentType },
  });
  return {
    uploadId,
    upload: { url, method: "PUT", headers: { "Content-Type": req.contentType } },
    expiresAt: new Date(now.getTime() + PRESIGN_SECONDS * 1000).toISOString(),
    maxBytes: s.cfg.maxBytes,
  };
}

async function confirm(s: Session, req: UploadRequest): Promise<ConfirmResponse> {
  const uploadId = req.uploadId ?? "";
  if (!UPLOAD_ID_PATTERN.test(uploadId)) throw new HttpError(400, "bad_request", "uploadId is missing or malformed.");
  const ctx = await s.authorize(req.target);
  const staged = stagingKey(req.target.kind, req.target.id, uploadId, req.contentType);

  const head = await s.s3("HEAD", staged);
  if (head.status === 404 || head.status === 403) {
    // Without s3:ListBucket, S3 answers 403 for a missing key; with it, 404.
    s.log(`media-upload: confirm found no upload (HEAD ${head.status})`);
    throw new HttpError(409, "upload_not_found", "The upload was not found. It may have expired; upload the photo again.");
  }
  if (!head.ok) {
    s.log(`media-upload: confirm HEAD ${head.status}`);
    throw new HttpError(502, "storage_error", "Photo storage is not responding. Try again.");
  }
  const size = Number(head.headers.get("content-length"));
  if (!Number.isFinite(size) || size <= 0) {
    await s.discard(staged);
    throw new HttpError(400, "bad_request", "The upload is empty.");
  }
  if (size > s.cfg.maxBytes) {
    await s.discard(staged);
    throw new HttpError(413, "too_large", `Choose an image smaller than ${megabytes(s.cfg.maxBytes)} MB.`);
  }

  const first = await s.s3("GET", staged, { range: "bytes=0-15" });
  if (!first.ok) {
    await first.body?.cancel();
    s.log(`media-upload: confirm read ${first.status}`);
    throw new HttpError(502, "storage_error", "Photo storage is not responding. Try again.");
  }
  const actual = sniffImageType(new Uint8Array(await first.arrayBuffer()).slice(0, 16));
  const stored = (head.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (actual !== req.contentType || stored !== req.contentType) {
    await s.discard(staged);
    throw new HttpError(415, "unsupported_type", "That file is not the image it claims to be. Use a JPEG, PNG or WebP photo.");
  }

  const key = finalKey(ctx, uploadId, req.contentType);
  const copy = await s.s3("PUT", key, {
    "content-type": req.contentType,
    "x-amz-copy-source": encodePath(`/${s.cfg.bucket}/${staged}`),
    "x-amz-metadata-directive": "REPLACE",
    "x-amz-meta-target": `${req.target.kind}:${req.target.id}`,
    "x-amz-meta-uploaded-by": s.uploader(),
  }, { "cache-control": IMMUTABLE });
  // CopyObject can fail with a 200 and an <Error> body.
  const copyBody = await copy.text();
  if (!copy.ok || copyBody.includes("<Error>")) {
    s.log(`media-upload: copy ${copy.status}`);
    throw new HttpError(502, "storage_error", "Could not save the photo. Try again.");
  }
  await s.discard(staged);

  const url = `${s.cfg.publicBaseUrl}/${key}`;
  await s.attach(req.target, url);
  return { url, key };
}

export async function handleMediaUpload(req: Request, deps: MediaUploadDeps): Promise<Response> {
  const log = deps.log ?? (() => {});
  const cors = corsHeaders(req, deps.getEnv);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed", message: "Use POST." }, 405, cors);

  const jwt = bearer(req);
  if (!jwt) return json({ error: "unauthenticated", message: "Sign in first." }, 401, cors);

  const loaded = readConfig(deps.getEnv);
  if ("problem" in loaded) {
    log(`media-upload: ${loaded.problem}`);
    return json({ error: "not_configured", message: "Photo uploads are not set up yet." }, 503, cors);
  }

  try {
    const body = await readBody(req);
    const session = new Session(deps, loaded.config, jwt, log);
    const result = body.action === "presign" ? await presign(session, body) : await confirm(session, body);
    return json(result, 200, cors);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.code, message: err.message }, err.status, cors);
    log(`media-upload: unexpected ${redact(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
    return json({ error: "internal", message: "Something went wrong. Try again." }, 500, cors);
  }
}
