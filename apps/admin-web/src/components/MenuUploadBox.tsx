'use client';

/**
 * The counter's version of the owner's menu step: photograph the menu or pick a
 * PDF while standing in the restaurant. Same queue, same rules, same files.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { MAX_MENU_FILES, MENU_ACCEPT, type MenuProblem, menuUploads } from '@sharmeats/menu-upload';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

const PROBLEM: Record<MenuProblem, string> = {
  type: 'This is not a photo or a PDF. Take a photo of the page instead.',
  size: 'This file is over 20 MB. Take photos of the pages instead.',
  unreadable: 'The phone could not open this file. Choose it again.',
  full: `This restaurant already has ${MAX_MENU_FILES} files. Remove one first.`,
  used: 'Dishes were made from this file, so it stays. Unmark it on Menu files first.',
  refused: 'This login could not send it. Sign in again with your authenticator code.',
  connection: 'The connection dropped. The other files are safe.',
};
const button = 'flex min-h-12 flex-1 cursor-pointer items-center justify-center rounded-xl px-4 py-3 text-center font-bold focus-within:outline focus-within:outline-2';

export function MenuUploadBox({ restaurantId, onBusy }: { restaurantId: string; onBusy?: (busy: boolean) => void }) {
  const queue = useMemo(() => menuUploads(createSupabaseBrowserClient(), process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, restaurantId), [restaurantId]);
  const { files, loadFailed, sending } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void queue.load(); }, [queue]);
  const uploading = sending.some(item => item.state !== 'failed');
  useEffect(() => { onBusy?.(uploading); }, [onBusy, uploading]);

  const pick = (chosen: FileList | null) => {
    setError(null);
    if (chosen?.length) queue.add([...chosen]);
  };
  const remove = async (id: string, name: string) => {
    if (!window.confirm(`Remove ${name}?`)) return;
    const problem = await queue.remove(id);
    setError(problem && PROBLEM[problem]);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <label className={`${button} bg-accent text-white`}>Take a photo
          <input type="file" accept="image/*" capture="environment" className="sr-only"
            onChange={event => { pick(event.target.files); event.target.value = ''; }} />
        </label>
        <label className={`${button} border border-line bg-white`}>Choose photos or a PDF
          <input type="file" multiple accept={MENU_ACCEPT} className="sr-only"
            onChange={event => { pick(event.target.files); event.target.value = ''; }} />
        </label>
      </div>
      {sending.map(item => (
        <div key={item.key} className="rounded-xl border border-line bg-white p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <bdi className="min-w-0 truncate font-semibold">{item.name}</bdi>
            <button type="button" className="min-h-11 shrink-0 underline" onClick={() => queue.cancel(item.key)}>{item.state === 'failed' ? 'Clear' : 'Cancel'}</button>
          </div>
          {item.state === 'failed' ? (
            <p role="alert" className="text-red">{PROBLEM[item.problem ?? 'connection']}{' '}
              {(item.problem === 'connection' || item.problem === 'full') && <button type="button" className="min-h-11 font-semibold underline" onClick={() => queue.retry(item.key)}>Try again</button>}</p>
          ) : (
            <>
              <progress className="w-full" max={100} value={Math.round(item.progress * 100)} aria-label={item.name} />
              <p className="text-ink2">{item.state === 'offline' ? 'No connection. It goes on from here by itself.' : item.state === 'waiting' ? 'Next in line'
                : item.state === 'checking' ? 'Checking the file…' : item.progress === 0 ? 'Getting it ready…' : `Sending, ${Math.round(item.progress * 100)}%`}</p>
            </>
          )}
        </div>
      ))}
      {!!files?.length && (
        <div className="rounded-xl border border-line bg-white p-3 text-sm">
          <p className="font-bold" role="status">{files.length} menu {files.length === 1 ? 'file' : 'files'} received</p>
          <ul>{files.map(file => (
            <li key={file.id} className="flex items-center justify-between gap-2">
              <bdi className="min-w-0 truncate">{file.file_name}</bdi>
              {!file.used && <button type="button" className="min-h-11 shrink-0 underline" aria-label={`Remove ${file.file_name}`} onClick={() => void remove(file.id, file.file_name)}>Remove</button>}
            </li>
          ))}</ul>
          <Link href={`/menu-files?restaurant=${restaurantId}`} className="mt-2 inline-block font-semibold text-accent">Make the dishes from these files</Link>
        </div>
      )}
      {loadFailed && files === null && <p role="alert" className="text-sm text-red">Could not load the menu files. <button type="button" className="underline" onClick={() => void queue.load()}>Try again</button></p>}
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
    </div>
  );
}
