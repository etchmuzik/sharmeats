'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MENU_BUCKET } from '@sharmeats/menu-upload';
import { changeView, usePartnerView } from '@/lib/partnerPages';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type AdminMenuFile, type MenuGroup, groupMenuFiles, stageLabel } from '@/lib/menuDraft';
import { SignOutButton } from '../SignOutButton';
import { Skeleton } from '../Skeleton';
import { useToast } from '../Toast';
import { DishDraft } from './DishDraft';

/**
 * Menus that restaurants sent as photos or PDFs, admin only. Pick a restaurant,
 * read the file, write the dishes next to it. The database decides who may see
 * a file and which menu may change.
 */
export default function MenuFilesPage() {
  const { id } = usePartnerView();
  return <MenuFiles key={id} target={id} />;
}

function MenuFiles({ target }: { target: string | null }) {
  const router = useRouter();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [files, setFiles] = useState<AdminMenuFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(target);

  const load = useCallback(async () => {
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('admin_menu_files', { p_restaurant_id: target });
      if (error || !Array.isArray(data)) throw new Error('Files unavailable');
      setFiles(data as AdminMenuFile[]);
      setFailed(false);
    } catch {
      setFiles(null);
      setFailed(true);
    }
  }, [target]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const supabase = createSupabaseBrowserClient();
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace('/login'); return; }
      const { data: me } = await supabase.from('users').select('role').eq('id', session.user.id).single();
      if (cancelled) return;
      setAllowed(me?.role === 'admin');
      if (me?.role === 'admin') await load();
    })();
    return () => { cancelled = true; };
  }, [router, load]);

  const groups = useMemo(() => groupMenuFiles(files ?? []), [files]);
  const group = groups.find(entry => entry.key === open);

  if (allowed === false) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg p-6 text-center">
        <div><h1 className="text-xl font-bold">Admin only</h1><div className="mt-4"><SignOutButton /></div></div>
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <h1 className="text-lg font-extrabold">Menu files</h1>
          <p className="text-xs text-ink3">{group ? group.name : 'Menus sent as photos or PDFs'}</p>
        </div>
        {open !== null && <button type="button" className="min-h-[44px] text-sm font-semibold text-accent" onClick={() => target !== null ? changeView(null, 0, true) : setOpen(null)}>All menus</button>}
      </header>
      <div className="mx-auto max-w-5xl p-4 sm:p-6">
        {failed && (
          <p role="alert" className="rounded-xl bg-redsoft p-4 text-sm text-red">Could not load the menu files. Sign in with your authenticator code, or{' '}
            <button type="button" className="underline" onClick={() => void load()}>try again</button>.</p>
        )}
        {!files && !failed && <Skeleton className="h-24 w-full" />}
        {files && (group ? <Menu key={group.key} group={group} onChanged={load} />
          : open !== null ? <p className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">No menu files match this restaurant. Check the link or return to All menus.</p>
            : groups.length === 0 ? <p className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">No menus yet. They show up here when a restaurant sends one.</p>
              : (
                <ul className="flex flex-col gap-3">
                  {groups.map(entry => (
                    <li key={entry.key}>
                      <button type="button" onClick={() => setOpen(entry.key)} className="w-full rounded-2xl border border-line bg-white p-4 text-start text-sm hover:border-accent">
                        <span className="flex items-center justify-between gap-2"><bdi className="font-extrabold">{entry.name}</bdi><span className="text-ink3">{new Date(entry.since).toLocaleDateString()}</span></span>
                        <span className="block text-ink2">{stageLabel(entry.stage)} · {entry.files.length} {entry.files.length === 1 ? 'file' : 'files'}</span>
                        <span className={entry.waiting ? 'text-amber-800' : 'text-green-700'}>{entry.waiting ? 'Dishes not made yet' : 'Dishes made'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ))}
      </div>
    </main>
  );
}

function Menu({ group, onChanged }: { group: MenuGroup; onChanged: () => Promise<void> }) {
  const { toast } = useToast();
  const [at, setAt] = useState(() => Math.max(0, group.files.findIndex(file => !file.used_at)));
  const [links, setLinks] = useState<Record<string, string>>({});
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = group.files[Math.min(at, group.files.length - 1)];
  const paths = group.files.map(entry => entry.storage_path).join('\n');

  useEffect(() => {
    let cancelled = false;
    void createSupabaseBrowserClient().storage.from(MENU_BUCKET).createSignedUrls(paths.split('\n'), 3600)
      .then(({ data }) => {
        if (!cancelled && data) setLinks(Object.fromEntries(data.flatMap(row => (row.path && row.signedUrl ? [[row.path, row.signedUrl]] : []))));
      }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [paths]);

  async function mark(ids: string[], used: boolean) {
    setBusy(true);
    const { error } = await createSupabaseBrowserClient().rpc('admin_mark_menu_files', { p_ids: ids, p_used: used });
    if (error) toast('Could not mark the file. Try again.', 'error');
    await onChanged();
    setBusy(false);
  }
  async function saved(count: number, all: boolean) {
    toast(`${count} ${count === 1 ? 'dish' : 'dishes'} added to ${group.name}.`, 'success');
    await mark(all ? group.files.map(entry => entry.id) : [file.id], true);
    if (!all) setAt(current => Math.min(current + 1, group.files.length - 1));
  }

  const link = links[file.storage_path];
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4 text-sm lg:sticky lg:top-24">
        <p className="text-ink2">{stageLabel(group.stage)} · {group.waiting ? `${group.waiting} of ${group.files.length} still to turn into dishes` : 'dishes made'}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Files">
          {group.files.map((entry, i) => (
            <button key={entry.id} type="button" aria-pressed={entry.id === file.id} onClick={() => { setAt(i); setUnreadable(null); }}
              className={`min-h-11 rounded-lg px-3 font-semibold ${entry.id === file.id ? 'bg-ink text-white' : 'border border-line'}`}>
              {i + 1}{entry.kind === 'pdf' && ' PDF'}{entry.used_at && ' ✓'}
            </button>
          ))}
        </div>
        <p className="truncate text-xs text-ink3"><bdi>{file.file_name}</bdi> · {Math.max(1, Math.round(file.bytes / 1024))} KB · {new Date(file.created_at).toLocaleString()}</p>
        {!link ? <Skeleton className="h-48 w-full" /> : file.kind === 'pdf' || unreadable === file.id ? (
          <a href={link} target="_blank" rel="noreferrer" className="rounded-xl border border-line p-6 text-center font-semibold text-accent underline">
            {file.kind === 'pdf' ? 'Open the PDF in a new tab' : 'This browser cannot show the photo here. Open the file'}
          </a>
        ) : (
          <a href={link} target="_blank" rel="noreferrer" title="Open full size">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={link} alt={`Menu file ${at + 1}`} onError={() => setUnreadable(file.id)} className="max-h-[70vh] w-full rounded-lg border border-line object-contain" />
          </a>
        )}
        <button type="button" disabled={busy} onClick={() => void mark([file.id], !file.used_at)} className="min-h-11 rounded-lg border border-line px-3 font-semibold disabled:opacity-40">
          {file.used_at ? 'Mark as not done yet' : 'Mark as done without adding dishes'}
        </button>
        {group.restaurantId && <Link href={`/menu?restaurant=${group.restaurantId}`} className="font-semibold text-accent">Open the restaurant’s menu</Link>}
      </section>
      {group.restaurantId
        ? <DishDraft key={group.restaurantId} restaurantId={group.restaurantId} file={file} visible={group.visible} fileCount={group.files.length} onSaved={saved} />
        : <p className="rounded-2xl border border-dashed border-line bg-white p-6 text-sm text-ink2">This person has not sent an application yet. You can make the dishes once they do.</p>}
    </div>
  );
}
