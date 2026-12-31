'use client';

/**
 * Hand over the menu as it is: a PDF or several photos. Never required, and it
 * can be left and picked up later. Sending goes on while the owner moves
 * through the application (packages/menu-upload holds the queue).
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  MAX_MENU_FILES, MENU_ACCEPT, MENU_BUCKET, type MenuFile, type MenuProblem, type MenuUploads, menuUploads,
} from '@sharmeats/menu-upload';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from '../MerchantLanguage';

type Text = (en: string, ar: string) => string;

export function menuProblem(problem: MenuProblem, text: Text): string {
  switch (problem) {
    case 'type': return text('This is not a photo or a PDF. Take a photo of the page instead.', 'هذا الملف ليس صورة ولا PDF. صوّر الصفحة بدلًا منه.');
    case 'size': return text('This file is over 20 MB. Take photos of the pages instead.', 'حجم الملف أكبر من ٢٠ ميجابايت. صوّر الصفحات بدلًا منه.');
    case 'unreadable': return text('The phone could not open this file. Choose it again.', 'تعذّر على الهاتف فتح الملف. اختره مرة أخرى.');
    case 'full': return text(`You already sent ${MAX_MENU_FILES} files. Remove one first.`, 'أرسلت ٢٠ ملفًا بالفعل. احذف ملفًا أولًا.');
    case 'used': return text('We already made dishes from this file, so it stays.', 'أضفنا الأصناف من هذا الملف بالفعل، لذلك سيبقى محفوظًا.');
    case 'refused': return text('This login cannot send the menu. Sign out, sign in again and retry.', 'لا يمكن إرسال القائمة من هذا الحساب. سجّل الخروج ثم الدخول وحاول مرة أخرى.');
    default: return text('The connection dropped. Your other files are safe. Tap Try again.', 'انقطع الاتصال. ملفاتك الأخرى محفوظة. اضغط «حاول مرة أخرى».');
  }
}

const button = 'flex min-h-12 cursor-pointer items-center justify-center rounded-xl px-4 py-3 text-center font-semibold focus-within:outline focus-within:outline-2 focus-within:outline-sea';

export function useMenuQueue(restaurantId: string | null): MenuUploads {
  return useMemo(() => menuUploads(createSupabaseBrowserClient(), process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, restaurantId), [restaurantId]);
}

/** One line for the review step; it keeps counting while files are still on their way. */
export function MenuSummary() {
  const { text } = useMerchantLanguage();
  const queue = useMenuQueue(null);
  const { files, sending } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const here = files?.length ?? 0;
  const coming = sending.filter(item => item.state !== 'failed').length;
  if (!here && !coming) return <>{text('Menu still to add', 'قائمة الطعام لم تُضف بعد')}</>;
  return <>{text(`Menu files: ${here}`, `ملفات القائمة: ${here}`)}{coming > 0 && text(`, ${coming} on the way`, `، جارٍ إرسال ${coming}`)}</>;
}

export function MenuFiles({ restaurantId, onWaiting }: {
  /** null while there is no restaurant yet: before applying, or while a claim is checked. */
  restaurantId: string | null;
  /** How many files the team still has to make dishes from, and how many are on their way. */
  onWaiting?: (received: number, onTheWay: number) => void;
}) {
  const { text } = useMerchantLanguage();
  const queue = useMenuQueue(restaurantId);
  const { files, loadFailed, sending: own } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  // Files still on their way when the application was sent arrive at the new restaurant.
  const early = useMenuQueue(null);
  const earlyState = useSyncExternalStore(early.subscribe, early.snapshot, early.snapshot);
  const late = early === queue ? 0 : earlyState.sending.length;
  const sending = [
    ...(early === queue ? [] : earlyState.sending.map(item => ({ item, from: early, id: `early-${item.key}` }))),
    ...own.map(item => ({ item, from: queue, id: item.key })),
  ];

  const [links, setLinks] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const report = useRef(onWaiting);
  useEffect(() => { report.current = onWaiting; }, [onWaiting]);

  useEffect(() => { void queue.load(); }, [queue, late]);
  const received = files?.filter(file => !file.used).length ?? 0;
  const onTheWay = sending.filter(({ item }) => item.state !== 'failed').length;
  useEffect(() => { report.current?.(received, onTheWay); }, [received, onTheWay]);

  // Links are made ahead: a phone blocks a new tab that opens after a wait.
  useEffect(() => {
    if (!files?.length) return;
    let cancelled = false;
    void createSupabaseBrowserClient().storage.from(MENU_BUCKET)
      .createSignedUrls(files.map(file => file.storage_path), 3600)
      .then(({ data }) => {
        if (!cancelled && data) setLinks(Object.fromEntries(data.flatMap(row => (row.path && row.signedUrl ? [[row.path, row.signedUrl]] : []))));
      }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [files]);

  function pick(chosen: FileList | null) {
    setError(null);
    if (chosen?.length) queue.add([...chosen]);
  }
  async function remove(file: MenuFile, label: string) {
    if (!window.confirm(text(`Remove ${label}?`, `هل تريد حذف ${label}؟`))) return;
    setRemoving(file.id);
    setError(null);
    const problem = await queue.remove(file.id);
    setRemoving(null);
    if (problem) setError(menuProblem(problem, text));
  }

  let photos = 0;
  let pdfs = 0;
  const rows = (files ?? []).map(file => ({
    file,
    label: file.kind === 'pdf' ? `PDF ${++pdfs}` : text(`Photo ${++photos}`, `صورة ${photos}`),
  }));

  return (
    <section aria-label={text('Menu files', 'ملفات القائمة')} className="flex flex-col gap-3 text-sm">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={`${button} bg-accent text-white`}>
          {text('Take a photo', 'صوّر القائمة')}
          <input type="file" accept="image/*" capture="environment" className="sr-only"
            onChange={event => { pick(event.target.files); event.target.value = ''; }} />
        </label>
        <label className={`${button} border border-line text-ink`}>
          {text('Choose photos or a PDF', 'اختر صورًا أو ملف PDF')}
          <input type="file" multiple accept={MENU_ACCEPT} className="sr-only"
            onChange={event => { pick(event.target.files); event.target.value = ''; }} />
        </label>
      </div>
      <p className="text-ink2">{text(`One photo per page, prices easy to read. Up to ${MAX_MENU_FILES} files, 20 MB each. Only you and our team can open them.`,
        'صورة لكل صفحة والأسعار واضحة. حتى ٢٠ ملفًا، ٢٠ ميجابايت لكل ملف. لا يفتحها إلا أنت وفريقنا.')}</p>

      {sending.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={text('On the way', 'جارٍ الإرسال')}>
          {sending.map(({ item, from, id }) => (
            <li key={id} className="rounded-xl border border-line p-3">
              <div className="flex items-center justify-between gap-2">
                <bdi className="min-w-0 truncate font-medium">{item.name}</bdi>
                <button type="button" className="min-h-11 shrink-0 px-2 underline" onClick={() => from.cancel(item.key)}>
                  {item.state === 'failed' ? text('Clear', 'إزالة') : text('Cancel', 'إلغاء')}
                </button>
              </div>
              {item.state === 'failed' ? (
                <div role="alert" className="mt-1 text-red">
                  <p>{menuProblem(item.problem ?? 'connection', text)}</p>
                  {(item.problem === 'connection' || item.problem === 'full') && (
                    <button type="button" className="mt-1 min-h-11 font-semibold underline" onClick={() => from.retry(item.key)}>{text('Try again', 'حاول مرة أخرى')}</button>
                  )}
                </div>
              ) : (
                <>
                  <progress className="w-full" max={100} value={Math.round(item.progress * 100)} aria-label={item.name} />
                  <p className="text-ink2">{item.state === 'offline' ? text('No connection. We keep trying and go on from here.', 'لا يوجد اتصال. سنواصل المحاولة ونكمل من هنا.')
                    : item.state === 'waiting' ? text('Next in line', 'في الانتظار')
                      : item.state === 'checking' ? text('Checking the file…', 'جارٍ فحص الملف…')
                        : item.progress === 0 ? text('Getting it ready…', 'جارٍ التجهيز…')
                          : text(`Sending, ${Math.round(item.progress * 100)}%`, `جارٍ الإرسال، ${Math.round(item.progress * 100)}٪`)}</p>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {rows.length > 0 && (
        <div>
          <p className="font-bold" role="status">{text(`${rows.length} received`, `تم استلام ${rows.length}`)}</p>
          <ul className="mt-1 flex flex-col divide-y divide-line">
            {rows.map(({ file, label }) => (
              <li key={file.id} className="flex items-center justify-between gap-2 py-1">
                <span className="min-w-0">
                  <span className="block font-medium">{label}{file.used && text(' · dishes added', ' · أضيفت الأصناف')}</span>
                  <bdi className="block truncate text-xs text-ink2">{file.file_name}</bdi>
                </span>
                <span className="flex shrink-0 gap-3">
                  {links[file.storage_path] && (
                    <a className="flex min-h-11 items-center underline" href={links[file.storage_path]} target="_blank" rel="noopener noreferrer"
                      aria-label={text(`Open ${label}`, `فتح ${label}`)}>{text('Open', 'فتح')}</a>
                  )}
                  {!file.used && (
                    <button type="button" className="min-h-11 underline disabled:opacity-50" disabled={removing !== null}
                      aria-label={text(`Remove ${label}`, `حذف ${label}`)} onClick={() => void remove(file, label)}>
                      {removing === file.id ? text('Removing…', 'جارٍ الحذف…') : text('Remove', 'حذف')}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {loadFailed && files === null && (
        <p role="alert" className="text-red">{text('Could not load the files you sent.', 'تعذّر تحميل الملفات التي أرسلتها.')}{' '}
          <button type="button" className="min-h-11 underline" onClick={() => void queue.load()}>{text('Try again', 'حاول مرة أخرى')}</button></p>
      )}
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-red">{error}</p>}
    </section>
  );
}
