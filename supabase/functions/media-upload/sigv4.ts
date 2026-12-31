// AWS Signature Version 4 for the few S3 calls media-upload makes: a presigned PUT
// that the browser or app uploads to, and header-signed HEAD, ranged GET, copy and
// DELETE requests from the function itself.
//
// Written on Web Crypto instead of an AWS SDK, so the edge bundle stays small and
// there is no SDK version to pin. sigv4.test.ts pins every signature to values the
// official SDK signer (@smithy/signature-v4) produced for the same inputs, plus the
// presigned-URL example from the S3 documentation.

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Only for temporary (STS) credentials. */
  sessionToken?: string;
}

/** SHA-256 of an empty body: every request this function signs itself has none. */
export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const ALGORITHM = "AWS4-HMAC-SHA256";
const SERVICE = "s3";
const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

/** RFC 3986 escaping as SigV4 defines it: all but A-Z a-z 0-9 - . _ ~ (and "/" in paths). */
export function uriEncode(value: string, keepSlash = false): string {
  let out = "";
  for (const byte of encoder.encode(value)) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(ch) || (keepSlash && ch === "/")) out += ch;
    else out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

/** "/a b/c" -> "/a%20b/c": the object path exactly as S3 canonicalises it. */
export function encodePath(path: string): string {
  return uriEncode(path, true);
}

function amzDates(now: Date): { amzDate: string; shortDate: string } {
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return { amzDate, shortDate: amzDate.slice(0, 8) };
}

function credentialScope(shortDate: string, region: string): string {
  return `${shortDate}/${region}/${SERVICE}/aws4_request`;
}

function canonicalHeaders(headers: Record<string, string>): { block: string; names: string } {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase().trim(), value.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    block: entries.map(([name, value]) => `${name}:${value}\n`).join(""),
    names: entries.map(([name]) => name).join(";"),
  };
}

function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((name) => `${uriEncode(name)}=${uriEncode(params[name])}`)
    .join("&");
}

async function sign(
  credentials: AwsCredentials,
  region: string,
  amzDate: string,
  shortDate: string,
  canonicalRequest: string,
): Promise<string> {
  const stringToSign = [ALGORITHM, amzDate, credentialScope(shortDate, region), await sha256Hex(canonicalRequest)]
    .join("\n");
  const kDate = await hmac(encoder.encode("AWS4" + credentials.secretAccessKey), shortDate);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, SERVICE);
  const kSigning = await hmac(kService, "aws4_request");
  return toHex(await hmac(kSigning, stringToSign));
}

export interface PresignInput {
  credentials: AwsCredentials;
  region: string;
  /** Virtual-hosted bucket host, e.g. my-bucket.s3.eu-central-1.amazonaws.com. */
  host: string;
  method: string;
  /** Object path starting with "/". */
  path: string;
  expiresInSeconds: number;
  now: Date;
  /** Headers the uploader must send unchanged (e.g. content-type). Host is added. */
  headers?: Record<string, string>;
}

/** A query-signed URL. The payload is UNSIGNED-PAYLOAD, as S3 requires for these. */
export async function presignUrl(input: PresignInput): Promise<string> {
  const { amzDate, shortDate } = amzDates(input.now);
  const headers = canonicalHeaders({ ...(input.headers ?? {}), host: input.host });
  const query: Record<string, string> = {
    "X-Amz-Algorithm": ALGORITHM,
    "X-Amz-Credential": `${input.credentials.accessKeyId}/${credentialScope(shortDate, input.region)}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(input.expiresInSeconds),
    "X-Amz-SignedHeaders": headers.names,
  };
  if (input.credentials.sessionToken) query["X-Amz-Security-Token"] = input.credentials.sessionToken;
  const path = encodePath(input.path);
  const queryString = canonicalQuery(query);
  const canonicalRequest = [input.method, path, queryString, headers.block, headers.names, "UNSIGNED-PAYLOAD"]
    .join("\n");
  const signature = await sign(input.credentials, input.region, amzDate, shortDate, canonicalRequest);
  return `https://${input.host}${path}?${queryString}&X-Amz-Signature=${signature}`;
}

export interface SignInput {
  credentials: AwsCredentials;
  region: string;
  host: string;
  method: string;
  path: string;
  now: Date;
  /** Headers to sign and send (content-type, range, x-amz-*). Host and dates are added. */
  headers?: Record<string, string>;
  /** Hex SHA-256 of the body; defaults to the empty body. */
  payloadHash?: string;
}

/**
 * Header-signed request. Returns every header to send: the input headers plus host,
 * x-amz-date, x-amz-content-sha256, x-amz-security-token (when set) and authorization.
 */
export async function signRequest(input: SignInput): Promise<Record<string, string>> {
  const { amzDate, shortDate } = amzDates(input.now);
  const payloadHash = input.payloadHash ?? EMPTY_SHA256;
  const signed: Record<string, string> = {
    ...(input.headers ?? {}),
    host: input.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (input.credentials.sessionToken) signed["x-amz-security-token"] = input.credentials.sessionToken;
  const headers = canonicalHeaders(signed);
  const canonicalRequest = [input.method, encodePath(input.path), "", headers.block, headers.names, payloadHash]
    .join("\n");
  const signature = await sign(input.credentials, input.region, amzDate, shortDate, canonicalRequest);
  const scope = credentialScope(shortDate, input.region);
  return {
    ...signed,
    authorization:
      `${ALGORITHM} Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${headers.names}, Signature=${signature}`,
  };
}
