import { validateProofUpload } from './proofImage';
import { checkCaptureTime, checkProofOwner, proofRetentionMs, type PendingProof, type ProofCapture } from './pendingProofTypes';
export type { PendingProof, ProofCapture } from './pendingProofTypes';

interface Row {
  profileId: string;
  orderId: string;
  capturedAt: number;
  mime: string;
  blob: Blob | null;
}

const urls = new Map<string, { uri: string; capturedAt: number }>();
const urlKey = (profileId: string, orderId: string) => JSON.stringify([profileId, orderId]);
function release(key: string) {
  const old = urls.get(key);
  if (old) URL.revokeObjectURL(old.uri);
  urls.delete(key);
}

let channel: BroadcastChannel | undefined;
function updates() {
  if (!channel && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('sharmeats-pending-proof-changes');
    channel.onmessage = ({ data }) => {
      const old = urls.get(data?.key);
      if (old && (old.capturedAt < data.capturedAt || (data.removed && old.capturedAt === data.capturedAt))) {
        release(data.key);
      }
    };
  }
  return channel;
}

function view(row: Row): PendingProof | null {
  const key = urlKey(row.profileId, row.orderId);
  const old = urls.get(key);
  if (!row.blob) { release(key); return null; }
  if (old && old.capturedAt !== row.capturedAt) release(key);
  let url = urls.get(key);
  if (!url) {
    url = { uri: URL.createObjectURL(row.blob), capturedAt: row.capturedAt };
    urls.set(key, url);
    updates();
  }
  return { orderId: row.orderId, uri: url.uri, capturedAt: row.capturedAt, mime: row.mime, size: row.blob.size };
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sharmeats-driver-handoff-photos', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('photos', { keyPath: ['profileId', 'orderId'] });
      store.createIndex('profile', 'profileId');
      store.createIndex('captured', 'capturedAt');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// The read, timestamp comparison and mutation all run inside ONE transaction.
// IndexedDB serializes concurrent writers across tabs. A successful request
// alone is insufficient: wait for the transaction (including quota checks).
async function change<T>(work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Photo storage transaction failed'));
      const cutoff = Date.now() - proofRetentionMs;
      for (const [key, url] of urls) if (url.capturedAt <= cutoff) release(key);
      const expired = store.index('captured').openKeyCursor(IDBKeyRange.upperBound(cutoff));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); return; }
        work(store, value => { result = value; });
      };
    });
  } finally {
    db.close();
  }
}

function readRow(profileId: string, orderId: string) {
  return change<Row | undefined>((store, done) => {
    const request = store.get([profileId, orderId]);
    request.onsuccess = () => done(request.result);
  });
}

function savedPhoto(row: Row) {
  const saved = view(row);
  if (!saved) throw new Error('This capture has already been removed');
  return saved;
}

export async function putPendingProof(profileId: string, orderId: string, capture: ProofCapture): Promise<PendingProof> {
  checkProofOwner(profileId, orderId);
  checkCaptureTime(capture.capturedAt);
  // A page reload revokes the original camera URL. A retry can use the
  // durable bytes even after the camera and its temporary URL are gone.
  const existing = await readRow(profileId, orderId);
  if (existing && existing.capturedAt >= capture.capturedAt) return savedPhoto(existing);
  if (!/^(blob:|data:image\/)/i.test(capture.uri)) throw new Error('Expected a local camera photo');
  const response = await fetch(capture.uri);
  if (!response.ok) throw new Error('The camera photo could not be read');
  const blob = await response.blob();
  if (!blob.size) throw new Error('The photo is empty');
  const { contentType } = validateProofUpload(capture.mime || blob.type, Math.max(blob.size, capture.size ?? 0));
  const row = await change<Row>((store, done) => {
    const read = store.get([profileId, orderId]);
    read.onsuccess = () => {
      const existing = read.result as Row | undefined;
      if (existing && existing.capturedAt >= capture.capturedAt) { done(existing); return; }
      const saved: Row = { profileId, orderId, capturedAt: capture.capturedAt, mime: contentType, blob };
      store.put(saved);
      done(saved);
    };
  });
  const current = savedPhoto(row);
  updates()?.postMessage({ key: urlKey(profileId, orderId), capturedAt: current.capturedAt });
  return current;
}

export async function getPendingProof(profileId: string, orderId: string): Promise<PendingProof | null> {
  checkProofOwner(profileId, orderId);
  const row = await readRow(profileId, orderId);
  if (row) return view(row);
  release(urlKey(profileId, orderId));
  return null;
}

export async function listPendingProofs(profileId: string): Promise<PendingProof[]> {
  checkProofOwner(profileId);
  const rows = await change<Row[]>((store, done) => {
    const read = store.index('profile').getAll(profileId);
    read.onsuccess = () => done(read.result);
  });
  return rows.map(view).filter((record): record is PendingProof => record !== null);
}

export async function removePendingProof(profileId: string, orderId: string, capturedAt: number): Promise<boolean> {
  checkProofOwner(profileId, orderId);
  const removed = await change<boolean>((store, done) => {
    const read = store.get([profileId, orderId]);
    read.onsuccess = () => {
      const existing = read.result as Row | undefined;
      if (!existing?.blob || existing.capturedAt !== capturedAt) { done(false); return; }
      // Retain only the timestamp. A slower blob read in another tab cannot
      // recreate an older photo after an upload completed.
      store.put({ ...existing, blob: null });
      done(true);
    };
  });
  const key = urlKey(profileId, orderId);
  if (urls.get(key)?.capturedAt === capturedAt) release(key);
  if (removed) updates()?.postMessage({ key, capturedAt, removed: true });
  return removed;
}
