import { Directory, File, Paths } from 'expo-file-system';
import { validateProofUpload } from './proofImage';
import { checkCaptureTime, checkProofOwner, proofRetentionMs, type PendingProof, type ProofCapture } from './pendingProofTypes';
export type { PendingProof, ProofCapture } from './pendingProofTypes';

const types: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const fileName = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.(\d+)\.(jpg|png|webp|removed|part-[a-z0-9]+)$/;
type Entry = { file: File; orderId: string; capturedAt: number; suffix: string };

// Serialize async camera copies with reads/retakes in this JS runtime. Only
// the atomic rename below makes bytes visible to a fresh app process.
let pending = Promise.resolve();
function serialized<T>(work: () => Promise<T> | T): Promise<T> {
  const next = pending.then(work);
  pending = next.then(() => undefined, () => undefined);
  return next;
}

function directory() {
  return new Directory(Paths.cache, 'driver-handoff-photos');
}

function entries(profileId: string): Map<string, Entry> {
  const dir = directory();
  const latest = new Map<string, Entry>();
  if (!dir.exists) return latest;
  const cutoff = Date.now() - proofRetentionMs;
  for (const file of dir.list()) {
    if (!(file instanceof File)) continue;
    const match = fileName.exec(file.name);
    if (!match) continue;
    const [, owner, orderId, stamp, suffix] = match;
    const capturedAt = Number(stamp);
    if (capturedAt <= cutoff) { file.delete(); continue; }
    if (owner !== profileId || suffix.startsWith('part-')) continue;
    const previous = latest.get(orderId);
    if (previous && (previous.capturedAt > capturedAt || (previous.capturedAt === capturedAt && previous.suffix === 'removed'))) {
      file.delete();
      continue;
    }
    previous?.file.delete();
    latest.set(orderId, { file, orderId, capturedAt, suffix });
  }
  return latest;
}

function photo(entry?: Entry): PendingProof | null {
  if (!entry || entry.suffix === 'removed') return null;
  return { orderId: entry.orderId, uri: entry.file.uri, capturedAt: entry.capturedAt, mime: types[entry.suffix], size: entry.file.size };
}

export function putPendingProof(profileId: string, orderId: string, capture: ProofCapture): Promise<PendingProof> {
  return serialized(async () => {
    checkProofOwner(profileId, orderId);
    checkCaptureTime(capture.capturedAt);
    const current = entries(profileId).get(orderId);
    if (current && current.capturedAt >= capture.capturedAt) {
      const saved = photo(current);
      if (saved) return saved;
      throw new Error('This capture has already been removed');
    }
    if (!/^(file|content):\/\//.test(capture.uri)) throw new Error('Expected a local camera photo');
    const source = new File(capture.uri);
    const dir = directory();
    dir.create({ intermediates: true, idempotent: true });
    const base = `${profileId}.${orderId}.${capture.capturedAt}`;
    const partialName = base + '.part-' + Math.random().toString(36).slice(2);
    const partial = new File(dir, partialName);
    try {
      await source.copy(partial);
      const size = partial.size;
      const { extension } = validateProofUpload(capture.mime || source.type, Math.max(size, capture.size ?? 0));
      if (size <= 0) throw new Error('The photo is empty');
      const complete = new File(dir, base + '.' + extension);
      if (!complete.exists) await partial.move(complete);
      const saved = photo(entries(profileId).get(orderId));
      if (!saved) throw new Error('This capture has already been removed');
      return saved;
    } finally {
      // move() updates the File object's URI, so check the original temp path.
      const unfinished = new File(dir, partialName);
      if (unfinished.exists) unfinished.delete();
    }
  });
}

export function getPendingProof(profileId: string, orderId: string): Promise<PendingProof | null> {
  return serialized(() => { checkProofOwner(profileId, orderId); return photo(entries(profileId).get(orderId)); });
}

export function listPendingProofs(profileId: string): Promise<PendingProof[]> {
  return serialized(() => {
    checkProofOwner(profileId);
    return Array.from(entries(profileId).values(), photo).filter((record): record is PendingProof => record !== null);
  });
}

export function removePendingProof(profileId: string, orderId: string, capturedAt: number): Promise<boolean> {
  return serialized(() => {
    checkProofOwner(profileId, orderId);
    const current = entries(profileId).get(orderId);
    if (!current || current.suffix === 'removed' || current.capturedAt !== capturedAt) return false;
    // Publish a zero-byte tombstone first. A late put for this same capture
    // cannot revive uploaded bytes, even if the process stops before delete.
    new File(directory(), `${profileId}.${orderId}.${capturedAt}.removed`).create();
    current.file.delete();
    return true;
  });
}
