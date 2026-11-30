/// <reference types="node" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getPendingProof, listPendingProofs, putPendingProof, removePendingProof } from './pendingProofStorage';

const sandbox = vi.hoisted(() => ({ path: '' }));

// Exercise real private files and renames behind the Expo File/Directory API.
vi.mock('expo-file-system', () => {
  class LocalFile {
    path: string;
    constructor(parent: string | LocalDirectory, name?: string) {
      this.path = typeof parent === 'string' ? fileURLToPath(parent) : join(parent.path, name!);
    }
    get name() { return basename(this.path); }
    get uri() { return pathToFileURL(this.path).href; }
    get type() { return 'image/jpeg'; }
    get exists() { return existsSync(this.path); }
    get size() { return statSync(this.path).size; }
    delete() { rmSync(this.path); }
    create() { writeFileSync(this.path, '', { flag: 'wx' }); }
    async copy(file: LocalFile) { await copyFile(this.path, file.path); }
    async move(file: LocalFile) { await rename(this.path, file.path); this.path = file.path; }
  }
  class LocalDirectory {
    path: string;
    constructor(parent: string, name: string) { this.path = join(parent, name); }
    get exists() { return existsSync(this.path); }
    create() { mkdirSync(this.path, { recursive: true }); }
    list() { return readdirSync(this.path).map(name => new LocalFile(this, name)); }
  }
  return { File: LocalFile, Directory: LocalDirectory, Paths: { get cache() { return sandbox.path; } } };
});

beforeEach(() => { sandbox.path = mkdtempSync(join(tmpdir(), 'pending-proof-test-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(sandbox.path, { recursive: true, force: true }); });

function capture(capturedAt: number, contents: string) {
  const path = join(sandbox.path, contents + '.jpg');
  writeFileSync(path, contents);
  return { uri: pathToFileURL(path).href, capturedAt };
}

it('recovers the saved bytes and original capture time after a fresh module load, scoped to one driver', async () => {
  const input = capture(Date.now() - 100, 'first');
  const saved = await putPendingProof('driver-a', 'order-a', input);
  rmSync(fileURLToPath(input.uri));
  vi.resetModules();
  const restored = await import('./pendingProofStorage');
  expect(await restored.getPendingProof('driver-a', 'order-a')).toEqual(saved);
  expect(await restored.listPendingProofs('driver-b')).toEqual([]);
  expect(await restored.removePendingProof('driver-b', 'order-a', saved.capturedAt)).toBe(false);
  expect(saved.uri).not.toBe(input.uri);
  expect(saved.size).toBe(5);
});

it('keeps a retake through stale writes and acknowledgments, then deletes its bytes exactly once', async () => {
  const earlier = capture(Date.now() - 200, 'earlier');
  const later = capture(earlier.capturedAt + 1, 'later');
  const first = await putPendingProof('driver', 'order', earlier);
  const [replacement, replay, staleAck] = await Promise.all([
    putPendingProof('driver', 'order', later),
    putPendingProof('driver', 'order', earlier),
    removePendingProof('driver', 'order', first.capturedAt),
  ]);
  expect(replay).toEqual(replacement);
  expect(staleAck).toBe(false);
  expect(existsSync(fileURLToPath(first.uri))).toBe(false);
  expect(await removePendingProof('driver', 'order', replacement.capturedAt)).toBe(true);
  expect(existsSync(fileURLToPath(replacement.uri))).toBe(false);
  expect(await removePendingProof('driver', 'order', replacement.capturedAt)).toBe(false);
  await expect(putPendingProof('driver', 'order', earlier)).rejects.toThrow('removed');
  expect(await listPendingProofs('driver')).toEqual([]);
});

it('preserves the first photo after a failed retake and removes expired bytes even on a different account', async () => {
  const input = capture(Date.now() - 100, 'first');
  const saved = await putPendingProof('driver-a', 'order', input);
  await expect(putPendingProof('driver-a', 'order', { ...input, capturedAt: input.capturedAt + 1, size: 6 * 1024 * 1024 })).rejects.toThrow('5 MB');
  expect(await getPendingProof('driver-a', 'order')).toEqual(saved);
  vi.spyOn(Date, 'now').mockReturnValue(input.capturedAt + 8 * 24 * 60 * 60 * 1000);
  expect(await listPendingProofs('driver-b')).toEqual([]);
  expect(existsSync(fileURLToPath(saved.uri))).toBe(false);
});
