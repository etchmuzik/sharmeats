import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import { MenuFiles } from './MenuFiles';

const server = vi.hoisted(() => ({
  files: [] as { id: string; file_name: string; kind: string; storage_path: string; created_at: string; used: boolean }[],
  stored: [] as string[],
  /** What the storage service has of each unfinished file. */
  uploads: new Map<string, { path: string; type: string; size: number; have: number }>(),
  calls: [] as object[],
  answer: null as string | null,
  dropAfterCreate: 0,
  signedOut: null as null | ((event: string) => void),
}));
const failure = (code: string) => ({ message: 'non-2xx', context: { json: async () => ({ error: code }) } });

vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'u1' } } } }),
      onAuthStateChange: (listener: (event: string) => void) => { server.signedOut = listener; },
    },
    rpc: async () => ({ data: [...server.files], error: null }),
    functions: { invoke: async (_: string, { body }: { body: { action: string; path?: string; name?: string; id?: string } }) => {
      server.calls.push(body);
      if (server.answer) return { data: null, error: failure(server.answer) };
      if (body.action === 'remove') server.files = server.files.filter(file => file.id !== body.id);
      else if (!server.files.some(file => file.storage_path === body.path)) {
        server.files.push({ id: `f${server.files.length + 1}`, file_name: body.name!, kind: body.path!.endsWith('.pdf') ? 'pdf' : 'photo',
          storage_path: body.path!, created_at: '2026-12-30T10:00:00Z', used: false });
      }
      return { data: { ok: true }, error: null };
    } },
    storage: { from: () => ({
      list: async () => ({ data: server.stored.map(path => ({ name: path.split('/').pop() })), error: null }),
      createSignedUrls: async (paths: string[]) => ({ data: paths.map(path => ({ path, signedUrl: `https://files.invalid/${path}` })), error: null }),
    }) },
  }),
}));

/** A stand-in for the browser's uploader, talking to the storage service above. */
class FakeRequest {
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void; onerror?: () => void; onabort?: () => void;
  status = 0;
  private method = ''; private url = '';
  private sent: Record<string, string> = {};
  private answers: Record<string, string> = {};
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.sent[name] = value; }
  getResponseHeader(name: string) { return this.answers[name] ?? null; }
  abort() { this.onabort?.(); }
  send(body: Blob | null) { setTimeout(() => this.answer(body), 0); }
  private answer(body: Blob | null) {
    if (this.method === 'POST') {
      const meta = Object.fromEntries(this.sent['upload-metadata'].split(',').map(pair => pair.split(' ')).map(([name, value]) => [name, atob(value)]));
      if (server.stored.includes(meta.objectName)) this.status = 409;
      else {
        const id = `https://project.invalid/upload/${server.uploads.size + 1}`;
        server.uploads.set(id, { path: meta.objectName, type: meta.contentType, size: Number(this.sent['upload-length']), have: 0 });
        this.status = 201;
        this.answers = { location: id };
      }
    } else {
      const upload = server.uploads.get(this.url)!;
      if (this.method === 'PATCH') {
        if (server.dropAfterCreate > 0) { server.dropAfterCreate--; this.onerror?.(); return; }
        this.upload.onprogress?.({ loaded: body!.size });
        upload.have += body!.size;
        if (upload.have === upload.size) server.stored.push(upload.path);
        this.status = 204;
      } else this.status = 200;
      this.answers = { 'upload-offset': String(upload.have) };
    }
    this.onload?.();
  }
}

const pdf = (name = 'menu.pdf', extra = '') => new File([`%PDF-1.7 ${extra}`], name, { type: 'application/pdf', lastModified: 1 });
const photo = (name: string, mark: number) => new File([new Uint8Array([0xff, 0xd8, 0xff, mark])], name, { type: 'image/jpeg', lastModified: mark });
const waiting = vi.fn();
const view = (restaurantId: string | null = 'r1') =>
  render(<MerchantLanguageProvider><MenuFiles restaurantId={restaurantId} onWaiting={waiting} /></MerchantLanguageProvider>);
const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText('Choose photos or a PDF'), { target: { files } });

beforeEach(() => {
  localStorage.clear();
  server.signedOut?.('SIGNED_OUT');
  Object.assign(server, { files: [], stored: [], calls: [], answer: null, dropAfterCreate: 0 });
  server.uploads.clear();
  waiting.mockReset();
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
});
afterEach(() => vi.unstubAllGlobals());

it('takes several photos and a PDF at once, one after the other', async () => {
  view();
  choose(photo('IMG_1.jpg', 1), photo('IMG_2.jpg', 2), pdf());
  expect(await screen.findByText('3 received')).toBeVisible();
  expect(screen.getByText('Photo 2')).toBeVisible();
  expect(screen.getByText('PDF 1')).toBeVisible();
  expect(server.stored.map(path => path.replace(/[0-9a-f-]{36}/, 'content'))).toEqual(['u1/r1/content.jpg', 'u1/r1/content.jpg', 'u1/r1/content.pdf']);
  expect([...server.uploads.values()].map(upload => upload.type)).toEqual(['image/jpeg', 'image/jpeg', 'application/pdf']);
  await waitFor(() => expect(waiting).toHaveBeenLastCalledWith(3, 0));
  expect(await screen.findByRole('link', { name: 'Open PDF 1' })).toHaveAttribute('href', expect.stringContaining('https://files.invalid/u1/r1/'));
});

it('makes no second copy when the same file is chosen again, now or on another visit', async () => {
  const first = view();
  choose(pdf(), pdf());
  expect(await screen.findByText('1 received')).toBeVisible();
  choose(pdf('renamed.pdf'));
  await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
  expect(server.files).toHaveLength(1);
  first.unmount();
  server.signedOut?.('SIGNED_OUT');
  server.files = [];
  view();
  choose(pdf());
  expect(await screen.findByText('1 received')).toBeVisible();
  expect(server.uploads.size).toBe(1);
});

it('goes on by itself after the connection drops, without starting over', async () => {
  server.dropAfterCreate = 1;
  view();
  choose(pdf());
  expect(await screen.findByText(/No connection/)).toBeVisible();
  fireEvent(window, new Event('online'));
  expect(await screen.findByText('1 received')).toBeVisible();
  expect(server.uploads.size).toBe(1);
  expect(server.files).toHaveLength(1);
});

it('records a file that arrived just before the page was closed', async () => {
  server.stored = ['u1/new/00000000-0000-4000-8000-000000000001.pdf'];
  view(null);
  expect(await screen.findByText('1 received')).toBeVisible();
  expect(server.calls).toEqual([{ action: 'add', path: 'u1/new/00000000-0000-4000-8000-000000000001.pdf', name: 'Menu.pdf' }]);
});

it('says in plain words why a file was refused, and keeps the others', async () => {
  view();
  choose(new File(['PK zip file'], 'menu.docx', { type: 'application/pdf' }), pdf());
  expect(await screen.findByText(/not a photo or a PDF/)).toBeVisible();
  expect(await screen.findByText('1 received')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(screen.queryByText(/not a photo or a PDF/)).toBeNull();
  server.answer = 'too_many_files';
  choose(pdf('second.pdf', 'another'));
  expect(await screen.findByText(/already sent 20 files/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
});

it('removes a waiting file, but not one the dishes were made from', async () => {
  vi.stubGlobal('confirm', () => true);
  server.files = [
    { id: 'a', file_name: 'front.jpg', kind: 'photo', storage_path: 'u1/r1/a.jpg', created_at: '1', used: true },
    { id: 'b', file_name: 'back.jpg', kind: 'photo', storage_path: 'u1/r1/b.jpg', created_at: '2', used: false },
  ];
  view();
  expect(await screen.findByText('Photo 1 · dishes added')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Remove Photo 1' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Photo 2' }));
  expect(await screen.findByText('1 received')).toBeVisible();
  expect(server.calls).toEqual([{ action: 'remove', id: 'b' }]);
});

it('speaks Arabic', async () => {
  localStorage.setItem('sharmeats.merchant.language', 'ar');
  view();
  expect(await screen.findByLabelText('صوّر القائمة')).toHaveAttribute('capture', 'environment');
  expect(screen.getByText(/صورة لكل صفحة/)).toBeVisible();
});
