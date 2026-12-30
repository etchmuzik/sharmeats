import { MenuFileError } from './prepare';

/**
 * Sends one file to Supabase Storage in resumable steps (the TUS protocol that
 * Storage speaks). When the line drops, the next try asks the server how much it
 * has and goes on from there.
 */
export interface ResumableUpload {
  /** https://<project>.supabase.co */
  url: string;
  key: string;
  bucket: string;
  path: string;
  type: string;
  blob: Blob;
  /** A fresh sign-in token for each step; a long upload outlives one. */
  token: () => Promise<string>;
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}

/** Storage takes steps of exactly this size, except the last. */
const STEP = 6 * 1024 * 1024;
/** No byte moved for this long: treat the line as dropped. */
const STALLED_AFTER = 45_000;

interface Answer { status: number; header: (name: string) => string | null }

// XMLHttpRequest, because fetch can't tell how much of a body has left the phone.
function send(method: string, url: string, headers: Record<string, string>, body: Blob | null,
  signal: AbortSignal, onSent?: (bytes: number) => void): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let watch: ReturnType<typeof setTimeout>;
    const alive = () => { clearTimeout(watch); watch = setTimeout(() => request.abort(), STALLED_AFTER); };
    const stop = () => request.abort();
    const end = (finish: () => void) => { clearTimeout(watch); signal.removeEventListener('abort', stop); finish(); };
    request.open(method, url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = event => { alive(); onSent?.(event.loaded); };
    request.onload = () => end(() => resolve({ status: request.status, header: name => request.getResponseHeader(name) }));
    request.onerror = request.onabort = () => end(() => reject(new Error('connection')));
    if (signal.aborted) { reject(new Error('connection')); return; }
    signal.addEventListener('abort', stop);
    alive();
    request.send(body);
  });
}

const encoded = (value: string) => btoa(String.fromCharCode(...new TextEncoder().encode(value)));

/** One upload that remembers how far it got, so `run` can simply be called again. */
export function resumableUpload(options: ResumableUpload): { run: () => Promise<void> } {
  const { blob, signal } = options;
  let location: string | null = null;

  const headers = async () => ({
    authorization: `Bearer ${await options.token()}`, apikey: options.key, 'tus-resumable': '1.0.0',
  });
  const refuse = (status: number): never => {
    if (status === 413) throw new MenuFileError('size');
    if (status === 415) throw new MenuFileError('type');
    // 400 and 403 are the storage rules saying no. 401 is a token that just ran out.
    if (status === 400 || status === 403) throw new MenuFileError('refused');
    throw new Error(`storage ${status}`);
  };

  return {
    async run() {
      let offset = 0;
      if (location) {
        const answer = await send('HEAD', location, await headers(), null, signal);
        const at = Number(answer.header('upload-offset') ?? NaN);
        if (answer.status < 300 && Number.isInteger(at)) offset = at;
        else if (answer.status === 404 || answer.status === 410) location = null; // Finished or forgotten: start again below.
        else refuse(answer.status);
      }
      if (!location) {
        const answer = await send('POST', `${options.url}/storage/v1/upload/resumable`, {
          ...await headers(),
          'x-upsert': 'false',
          'upload-length': String(blob.size),
          'upload-metadata': Object.entries({ bucketName: options.bucket, objectName: options.path, contentType: options.type, cacheControl: '3600' })
            .map(([name, value]) => `${name} ${encoded(value)}`).join(','),
        }, null, signal);
        if (answer.status === 409) { options.onProgress(1); return; } // Its name is its content: already there is done.
        const at = answer.header('location');
        if (answer.status !== 201 || !at) return refuse(answer.status);
        location = new URL(at, options.url).href;
      }
      options.onProgress(offset / blob.size);
      while (offset < blob.size) {
        const from = offset;
        const answer = await send('PATCH', location, {
          ...await headers(), 'upload-offset': String(from), 'content-type': 'application/offset+octet-stream',
        }, blob.slice(from, from + STEP), signal, sent => options.onProgress(Math.min(1, (from + sent) / blob.size)));
        if (answer.status >= 300) {
          if (answer.status === 409) throw new Error('offset'); // Ask again how much arrived.
          return refuse(answer.status);
        }
        const at = Number(answer.header('upload-offset') ?? NaN);
        if (!Number.isInteger(at) || at <= from) throw new Error('offset');
        offset = at;
      }
    },
  };
}
