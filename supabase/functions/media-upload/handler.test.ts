// Tests for media-upload. PostgREST and S3 are faked; nothing leaves the process.
// Run: deno test supabase/functions/media-upload/
import { assert, assertEquals, assertFalse, assertMatch } from "jsr:@std/assert@1";
import { handleMediaUpload, type MediaUploadDeps } from "./handler.ts";

const ITEM = "290b5cd0-26e3-49b4-85e3-8bf33e726c6f";
const PLACE = "7d3c1a2b-0000-4000-8000-000000000001";
const SECTION = "2f0ffbd0-7458-4d95-87eb-5bf1ca1c248e";
const UPLOADER = "5b0c2c1e-8d6a-4c55-9a39-2f1e0c7b9d10";
const S3_HOST = "sharmeats-media-test.s3.eu-central-1.amazonaws.com";
const REST = "https://proj.supabase.co/rest/v1/";

const ENV: Record<string, string> = {
  S3_MEDIA_BUCKET: "sharmeats-media-test",
  S3_MEDIA_REGION: "eu-central-1",
  S3_MEDIA_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
  S3_MEDIA_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  MEDIA_PUBLIC_BASE_URL: "https://media.sharmeats.online/",
  SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-secret-do-not-leak",
};

function b64url(text: string): string {
  return btoa(text).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
const USER_JWT = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${
  b64url(JSON.stringify({ sub: UPLOADER, role: "authenticated" }))
}.signature-part`;

const WEBP = new TextEncoder().encode("RIFF\x24\x00\x00\x00WEBPVP8 rest-of-image");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const IMMUTABLE = "public, max-age=31536000, immutable";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body?: string;
}

interface World {
  role: string | null;
  manager: boolean;
  itemExists: boolean;
  staged?: { type: string; bytes: Uint8Array; size?: number };
  copyStatus?: number;
  patchStatus?: number;
  calls: Call[];
  logs: string[];
}

function world(overrides: Partial<World> = {}): World {
  return { role: "merchant_staff", manager: true, itemExists: true, calls: [], logs: [], ...overrides };
}

function deps(w: World, env: Record<string, string> = ENV): MediaUploadDeps {
  return {
    getEnv: (name) => env[name],
    now: () => new Date("2026-12-06T12:00:00Z"),
    newUploadId: () => "k7x2q9ab3d",
    log: (line) => w.logs.push(line),
    fetch: (url, init = {}) => {
      const method = init.method ?? "GET";
      const headers = new Headers(init.headers);
      const body = typeof init.body === "string" ? init.body : undefined;
      w.calls.push({ url, method, headers, body });
      return Promise.resolve(route(w, url, method, headers, body));
    },
  };
}

function route(w: World, url: string, method: string, headers: Headers, body?: string): Response {
  if (url === `${REST}rpc/auth_role`) {
    if (headers.get("authorization") !== `Bearer ${USER_JWT}` || headers.get("apikey") !== ENV.SUPABASE_ANON_KEY) {
      return new Response('{"message":"JWT invalid"}', { status: 401 });
    }
    return Response.json(w.role);
  }
  if (url === `${REST}rpc/is_merchant_manager`) {
    assertEquals(JSON.parse(body ?? "{}"), { p_restaurant_id: PLACE });
    assertEquals(headers.get("authorization"), `Bearer ${USER_JWT}`);
    return Response.json(w.manager);
  }
  if (url.startsWith(`${REST}menu_items?`) && method === "GET") {
    assertEquals(headers.get("authorization"), `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`);
    return Response.json(
      w.itemExists
        ? [{
          id: ITEM,
          name: "Calamari Fritti",
          restaurant_id: PLACE,
          section: { id: SECTION, name: "Starters & Mezze" },
          restaurant: { id: PLACE, slug: "sanafir-seafood-restaurant" },
        }]
        : [],
    );
  }
  if (url.startsWith(`${REST}restaurants?`) && method === "GET") {
    return Response.json([{ id: PLACE, slug: "sanafir-seafood-restaurant" }]);
  }
  if (url.startsWith(REST) && method === "PATCH") return new Response(null, { status: w.patchStatus ?? 204 });
  if (url.startsWith(`https://${S3_HOST}/`)) {
    assertMatch(headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261206\//);
    assertFalse(headers.has("host"));
    if (method === "HEAD") {
      return w.staged
        ? new Response(null, {
          status: 200,
          headers: {
            "content-length": String(w.staged.size ?? w.staged.bytes.length),
            "content-type": w.staged.type,
          },
        })
        : new Response(null, { status: 404 });
    }
    if (method === "GET") return new Response(w.staged!.bytes.slice(0, 16), { status: 206 });
    if (method === "PUT") {
      return new Response('<CopyObjectResult><ETag>"abc"</ETag></CopyObjectResult>', { status: w.copyStatus ?? 200 });
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
  }
  return new Response(`unexpected ${method} ${url}`, { status: 599 });
}

function post(body: unknown, opts: { auth?: string | null; origin?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.auth !== null) headers.authorization = `Bearer ${opts.auth ?? USER_JWT}`;
  if (opts.origin) headers.origin = opts.origin;
  return new Request("https://proj.supabase.co/functions/v1/media-upload", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const presignItem = { action: "presign", target: { kind: "menu_item_image", id: ITEM }, contentType: "image/webp", bytes: 180_000 };
const confirmItem = { action: "confirm", target: { kind: "menu_item_image", id: ITEM }, contentType: "image/webp", uploadId: "k7x2q9ab3d" };
const s3Calls = (w: World) => w.calls.filter((c) => c.url.startsWith(`https://${S3_HOST}/`));
const patches = (w: World) => w.calls.filter((c) => c.method === "PATCH");

Deno.test("presign: a manager gets a 5-minute PUT URL into staging, bound to the target", async () => {
  const w = world();
  const res = await handleMediaUpload(post(presignItem), deps(w));
  assertEquals(res.status, 200);
  const out = await res.json();
  assertEquals(out.uploadId, "k7x2q9ab3d");
  assertEquals(out.upload.method, "PUT");
  assertEquals(out.upload.headers, { "Content-Type": "image/webp" });
  assertEquals(out.expiresAt, "2026-12-06T12:05:00.000Z");
  assertEquals(out.maxBytes, 5 * 1024 * 1024);
  const url = new URL(out.upload.url);
  assertEquals(url.host, S3_HOST);
  assertEquals(url.pathname, `/uploads/menu_item_image/${ITEM}/k7x2q9ab3d.webp`);
  assertEquals(url.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
  // Same inputs as the AWS SDK vector in sigv4.test.ts.
  assertEquals(url.searchParams.get("X-Amz-Signature"), "febfa618cadfc412a6b91b293df0a0ad91d7a9c4d0a2fb6daec3afaff642e385");
  assertEquals(s3Calls(w).length, 0);
  assertEquals(patches(w).length, 0);
});

Deno.test("presign: staff below manager are refused", async () => {
  const w = world({ manager: false });
  const res = await handleMediaUpload(post(presignItem), deps(w));
  assertEquals(res.status, 403);
  assertEquals((await res.json()).error, "forbidden");
});

Deno.test("presign: covers are admin-only; admins skip the manager check", async () => {
  const cover = { ...presignItem, target: { kind: "place_cover", id: PLACE } };
  const manager = world();
  assertEquals((await handleMediaUpload(post(cover), deps(manager))).status, 403);

  const admin = world({ role: "admin", manager: false });
  const res = await handleMediaUpload(post(cover), deps(admin));
  assertEquals(res.status, 200);
  assertEquals(new URL((await res.json()).upload.url).pathname, `/uploads/place_cover/${PLACE}/k7x2q9ab3d.webp`);
  assertFalse(admin.calls.some((c) => c.url.endsWith("rpc/is_merchant_manager")));
});

Deno.test("presign: refuses non-images and oversized files before any lookup", async () => {
  for (const contentType of ["image/gif", "image/svg+xml", "text/html", "image/heic"]) {
    const w = world();
    const res = await handleMediaUpload(post({ ...presignItem, contentType }), deps(w));
    assertEquals(res.status, 415, contentType);
    assertEquals(w.calls.length, 0);
  }
  const w = world();
  const res = await handleMediaUpload(post({ ...presignItem, bytes: 6 * 1024 * 1024 }), deps(w));
  assertEquals(res.status, 413);
  assertEquals(w.calls.length, 0);
});

Deno.test("presign: needs a valid session", async () => {
  assertEquals((await handleMediaUpload(post(presignItem, { auth: null }), deps(world()))).status, 401);
  const res = await handleMediaUpload(post(presignItem, { auth: "forged.token.here" }), deps(world()));
  assertEquals(res.status, 401);
  assertEquals((await res.json()).error, "unauthenticated");
});

Deno.test("presign: an unknown menu item is a 404", async () => {
  const res = await handleMediaUpload(post(presignItem), deps(world({ itemExists: false })));
  assertEquals(res.status, 404);
});

Deno.test("presign: malformed targets are a 400", async () => {
  for (const target of [{ kind: "menu_item_image", id: "1 or 1=1" }, { kind: "driver_photo", id: ITEM }, null]) {
    const res = await handleMediaUpload(post({ ...presignItem, target }), deps(world()));
    assertEquals(res.status, 400);
  }
});

Deno.test("missing AWS settings: 503, and the log names the setting, never a value", async () => {
  const w = world();
  const { S3_MEDIA_BUCKET: _bucket, ...env } = ENV;
  const res = await handleMediaUpload(post(presignItem), deps(w, env));
  assertEquals(res.status, 503);
  assertEquals((await res.json()).error, "not_configured");
  assert(w.logs.some((l) => l.includes("S3_MEDIA_BUCKET")));
  assertEquals(w.calls.length, 0);
});

Deno.test("a dotted bucket name is rejected as misconfiguration", async () => {
  const w = world();
  const res = await handleMediaUpload(post(presignItem), deps(w, { ...ENV, S3_MEDIA_BUCKET: "media.sharmeats.online" }));
  assertEquals(res.status, 503);
  assert(w.logs.some((l) => l.includes("invalid settings S3_MEDIA_BUCKET")));
});

Deno.test("confirm: validates, files under place/menu/section/images and links the item", async () => {
  const w = world({ staged: { type: "image/webp", bytes: WEBP } });
  const res = await handleMediaUpload(post(confirmItem), deps(w));
  assertEquals(res.status, 200);
  const out = await res.json();
  const key = "places/sanafir-seafood-restaurant/menu/starters-mezze/images/calamari-fritti-290b5cd0-k7x2q9ab3d.webp";
  assertEquals(out.key, key);
  assertEquals(out.url, `https://media.sharmeats.online/${key}`);

  const s3 = s3Calls(w);
  assertEquals(s3.map((c) => c.method), ["HEAD", "GET", "PUT", "DELETE"]);
  assertEquals(s3[1].headers.get("range"), "bytes=0-15");
  const copy = s3[2];
  assertEquals(new URL(copy.url).pathname, `/${key}`);
  assertEquals(copy.headers.get("x-amz-copy-source"), `/sharmeats-media-test/uploads/menu_item_image/${ITEM}/k7x2q9ab3d.webp`);
  assertEquals(copy.headers.get("x-amz-metadata-directive"), "REPLACE");
  assertEquals(copy.headers.get("content-type"), "image/webp");
  assertEquals(copy.headers.get("cache-control"), IMMUTABLE);
  assertEquals(copy.headers.get("x-amz-meta-uploaded-by"), UPLOADER);
  assertEquals(copy.headers.get("x-amz-meta-target"), `menu_item_image:${ITEM}`);
  assertEquals(new URL(s3[3].url).pathname, `/uploads/menu_item_image/${ITEM}/k7x2q9ab3d.webp`);

  const [patch] = patches(w);
  assertEquals(patch.url, `${REST}menu_items?id=eq.${ITEM}`);
  assertEquals(JSON.parse(patch.body ?? "{}"), { image: out.url });
  assertEquals(patch.headers.get("authorization"), `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`);
});

Deno.test("confirm: the logo goes to brand/logo and restaurants.logo_url", async () => {
  const w = world({ staged: { type: "image/png", bytes: PNG } });
  const res = await handleMediaUpload(
    post({ action: "confirm", target: { kind: "place_logo", id: PLACE }, contentType: "image/png", uploadId: "k7x2q9ab3d" }),
    deps(w),
  );
  assertEquals(res.status, 200);
  const out = await res.json();
  assertEquals(out.key, "places/sanafir-seafood-restaurant/brand/logo/logo-k7x2q9ab3d.png");
  const [patch] = patches(w);
  assertEquals(patch.url, `${REST}restaurants?id=eq.${PLACE}`);
  assertEquals(JSON.parse(patch.body ?? "{}"), { logo_url: out.url });
});

Deno.test("confirm: a file that lies about its type is discarded, never copied or linked", async () => {
  const disguised = [
    { type: "image/webp", bytes: PNG },
    { type: "image/webp", bytes: new TextEncoder().encode("<html><script>alert(1)</script>") },
    { type: "image/png", bytes: PNG }, // a real PNG, but the caller declared WebP
  ];
  for (const staged of disguised) {
    const w = world({ staged });
    const res = await handleMediaUpload(post(confirmItem), deps(w));
    assertEquals(res.status, 415);
    assertEquals(s3Calls(w).map((c) => c.method), ["HEAD", "GET", "DELETE"]);
    assertEquals(patches(w).length, 0);
  }
});

Deno.test("confirm: a missing or expired upload is a 409 and nothing is linked", async () => {
  const w = world();
  const res = await handleMediaUpload(post(confirmItem), deps(w));
  assertEquals(res.status, 409);
  assertEquals((await res.json()).error, "upload_not_found");
  assertEquals(patches(w).length, 0);
});

Deno.test("confirm: an oversized upload is deleted and refused", async () => {
  const w = world({ staged: { type: "image/webp", bytes: WEBP, size: 6 * 1024 * 1024 } });
  const res = await handleMediaUpload(post(confirmItem), deps(w));
  assertEquals(res.status, 413);
  assertEquals(s3Calls(w).map((c) => c.method), ["HEAD", "DELETE"]);
  assertEquals(patches(w).length, 0);
});

Deno.test("confirm: a failed copy links nothing", async () => {
  const w = world({ staged: { type: "image/webp", bytes: WEBP }, copyStatus: 500 });
  const res = await handleMediaUpload(post(confirmItem), deps(w));
  assertEquals(res.status, 502);
  assertEquals(patches(w).length, 0);
});

Deno.test("confirm: re-checks authority (a demoted manager cannot finish an upload)", async () => {
  const w = world({ manager: false, staged: { type: "image/webp", bytes: WEBP } });
  const res = await handleMediaUpload(post(confirmItem), deps(w));
  assertEquals(res.status, 403);
  assertEquals(s3Calls(w).length, 0);
});

Deno.test("confirm: a malformed upload id is a 400", async () => {
  for (const uploadId of ["../../x", "K7X2Q9AB3D", "short", ""]) {
    const res = await handleMediaUpload(post({ ...confirmItem, uploadId }), deps(world()));
    assertEquals(res.status, 400, uploadId);
  }
});

Deno.test("CORS: dashboards may call it from the browser; other origins get no grant", async () => {
  const preflight = (origin: string) =>
    new Request("https://proj.supabase.co/functions/v1/media-upload", { method: "OPTIONS", headers: { origin } });
  const ok = await handleMediaUpload(preflight("https://merchant.sharmeats.online"), deps(world()));
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get("access-control-allow-origin"), "https://merchant.sharmeats.online");
  const other = await handleMediaUpload(preflight("https://evil.example"), deps(world()));
  assertEquals(other.headers.get("access-control-allow-origin"), null);

  const res = await handleMediaUpload(post(presignItem, { origin: "https://admin.sharmeats.online" }), deps(world()));
  assertEquals(res.headers.get("access-control-allow-origin"), "https://admin.sharmeats.online");
});

Deno.test("only POST is served", async () => {
  const res = await handleMediaUpload(new Request("https://proj.supabase.co/functions/v1/media-upload"), deps(world()));
  assertEquals(res.status, 405);
});

Deno.test("no secret ever reaches the log", async () => {
  const w = world({ staged: { type: "image/webp", bytes: WEBP }, copyStatus: 500, patchStatus: 500 });
  await handleMediaUpload(post(confirmItem), deps(w));
  await handleMediaUpload(post(presignItem), deps(w, { ...ENV, S3_MEDIA_REGION: "nowhere" }));
  const failing = world({ staged: { type: "image/webp", bytes: WEBP }, patchStatus: 500 });
  await handleMediaUpload(post(confirmItem), deps(failing));
  const logs = [...w.logs, ...failing.logs].join("\n");
  assert(logs.length > 0);
  for (const secret of [ENV.S3_MEDIA_SECRET_ACCESS_KEY, ENV.SUPABASE_SERVICE_ROLE_KEY, USER_JWT, "X-Amz-Signature="]) {
    assertFalse(logs.includes(secret), `log leaked ${secret}`);
  }
});
