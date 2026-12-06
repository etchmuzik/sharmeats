// Every expected value below was produced by the official AWS SDK signer
// (@smithy/signature-v4 with @aws-crypto/sha256-js) for the same inputs, except the
// first, which is the worked example in the S3 docs ("Authenticating Requests: Using
// Query Parameters"). If one of these drifts, the signer is wrong, not the vector.
// Run: deno test supabase/functions/media-upload/
import { assertEquals } from "jsr:@std/assert@1";
import { EMPTY_SHA256, encodePath, presignUrl, signRequest, uriEncode } from "./sigv4.ts";

const CREDS = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
const CREDS_STS = { ...CREDS, sessionToken: "FwoGZXIvYXdzEXAMPLETOKEN//+=" };
const REGION = "eu-central-1";
const HOST = "sharmeats-media-test.s3.eu-central-1.amazonaws.com";
const NOW = new Date("2026-12-06T12:00:00Z");
const STAGE = "/uploads/menu_item_image/290b5cd0-26e3-49b4-85e3-8bf33e726c6f/k7x2q9ab3d.webp";
const FINAL = "/places/sanafir-seafood-restaurant/menu/starters-mezze/images/calamari-fritti-290b5cd0-k7x2q9ab3d.webp";

function signatureOf(url: string): string {
  return new URL(url).searchParams.get("X-Amz-Signature") ?? "";
}

Deno.test("presign: matches the S3 documentation example", async () => {
  const url = await presignUrl({
    credentials: CREDS,
    region: "us-east-1",
    host: "examplebucket.s3.amazonaws.com",
    method: "GET",
    path: "/test.txt",
    expiresInSeconds: 86400,
    now: new Date("2013-05-24T00:00:00Z"),
  });
  assertEquals(signatureOf(url), "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
});

Deno.test("presign: PUT with a signed content-type matches the AWS SDK", async () => {
  const url = await presignUrl({
    credentials: CREDS,
    region: REGION,
    host: HOST,
    method: "PUT",
    path: STAGE,
    expiresInSeconds: 300,
    now: NOW,
    headers: { "content-type": "image/webp" },
  });
  const params = new URL(url).searchParams;
  assertEquals(new URL(url).host, HOST);
  assertEquals(new URL(url).pathname, STAGE);
  assertEquals(params.get("X-Amz-Credential"), "AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request");
  assertEquals(params.get("X-Amz-Date"), "20261206T120000Z");
  assertEquals(params.get("X-Amz-Expires"), "300");
  assertEquals(params.get("X-Amz-SignedHeaders"), "content-type;host");
  assertEquals(signatureOf(url), "febfa618cadfc412a6b91b293df0a0ad91d7a9c4d0a2fb6daec3afaff642e385");
});

Deno.test("presign: temporary credentials sign the security token", async () => {
  const url = await presignUrl({
    credentials: CREDS_STS,
    region: REGION,
    host: HOST,
    method: "PUT",
    path: STAGE,
    expiresInSeconds: 300,
    now: NOW,
    headers: { "content-type": "image/webp" },
  });
  assertEquals(new URL(url).searchParams.get("X-Amz-Security-Token"), CREDS_STS.sessionToken);
  assertEquals(signatureOf(url), "7ec72cf28cf2028e6031908d272f9f43434461b0b681968f45b40d9c739f0d4a");
});

Deno.test("header signing: HEAD matches the AWS SDK", async () => {
  const headers = await signRequest({ credentials: CREDS, region: REGION, host: HOST, method: "HEAD", path: STAGE, now: NOW });
  assertEquals(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=06720187e31e0fe28d27d87993b4f8eb4391b992fa97d9bcc9121f560c118f1c",
  );
  assertEquals(headers["x-amz-date"], "20261206T120000Z");
  assertEquals(headers["x-amz-content-sha256"], EMPTY_SHA256);
});

Deno.test("header signing: HEAD with temporary credentials matches the AWS SDK", async () => {
  const headers = await signRequest({ credentials: CREDS_STS, region: REGION, host: HOST, method: "HEAD", path: STAGE, now: NOW });
  assertEquals(headers["x-amz-security-token"], CREDS_STS.sessionToken);
  assertEquals(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=8fae08a75931dd7ce575a894e3e76077d677a62f50339d02177e4d47819bff86",
  );
});

Deno.test("header signing: ranged GET matches the AWS SDK", async () => {
  const headers = await signRequest({
    credentials: CREDS,
    region: REGION,
    host: HOST,
    method: "GET",
    path: STAGE,
    now: NOW,
    headers: { range: "bytes=0-15" },
  });
  assertEquals(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=d2095172006a9bda59ac282dcb17dceecd9095c2c0debac08f8001f205cd4080",
  );
});

Deno.test("header signing: copy with metadata matches the AWS SDK", async () => {
  const headers = await signRequest({
    credentials: CREDS,
    region: REGION,
    host: HOST,
    method: "PUT",
    path: FINAL,
    now: NOW,
    headers: {
      "content-type": "image/webp",
      "x-amz-copy-source": "/sharmeats-media-test" + STAGE,
      "x-amz-metadata-directive": "REPLACE",
      "x-amz-meta-uploaded-by": "user-123",
      "x-amz-meta-target": "menu_item_image:290b5cd0-26e3-49b4-85e3-8bf33e726c6f",
    },
  });
  assertEquals(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-copy-source;x-amz-date;x-amz-meta-target;x-amz-meta-uploaded-by;x-amz-metadata-directive, Signature=4aebbe1032ca0208cb34859abbf9d11cf6b9964a197fd93f42c1e1bb442170cb",
  );
});

Deno.test("header signing: DELETE matches the AWS SDK", async () => {
  const headers = await signRequest({ credentials: CREDS, region: REGION, host: HOST, method: "DELETE", path: STAGE, now: NOW });
  assertEquals(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261206/eu-central-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=d56218c85254a3c40d5292aa34caf042da063a6f996ea7588c82940d89f8ea1f",
  );
});

Deno.test("uriEncode follows SigV4 rules", () => {
  assertEquals(uriEncode("a b/c~d_e.f-g"), "a%20b%2Fc~d_e.f-g");
  assertEquals(uriEncode("é+"), "%C3%A9%2B");
  assertEquals(encodePath("/menu/a b/x.webp"), "/menu/a%20b/x.webp");
});
