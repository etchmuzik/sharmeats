'use client';

/**
 * Turns the menu files an owner sent into a list of dishes, on the owner's own
 * phone (packages/menu-read), and lets them correct and confirm it. Until they
 * confirm, the list lives in this browser only and the restaurant has no menu.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { MENU_BUCKET, type MenuFile } from '@sharmeats/menu-upload';
import { DOWNLOAD_MB, MenuReadError, type Progress, type ReadProblem, canReadMenus, readMenuFile } from '@sharmeats/menu-read';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  type DishProblem, type DraftDish, type MenuDraft, MAX_DISHES, addFound, changeDish, confirmedDishes, countDishes,
  loadMenuDraft, markReading, problemsOf, readingBrokeOff, saveMenuDraft,
} from '@/lib/menuReading';
import { useMerchantLanguage } from '../MerchantLanguage';
import { useMenuQueue } from './MenuFiles';

// Accessing window.localStorage itself can throw. Read it inside the draft helpers' try blocks.
const browserStore = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  removeItem: (key: string) => window.localStorage.removeItem(key),
};

type Text = (en: string, ar: string) => string;
const field = 'w-full min-w-0 rounded-lg border px-3 py-2 text-base outline-none focus:border-sea';
const quiet = 'min-h-11 rounded-lg border border-line px-3 font-semibold disabled:opacity-50';

function readProblem(problem: ReadProblem, text: Text): string {
  switch (problem) {
    case 'download': return text('The connection dropped while getting ready. Try again.', 'انقطع الاتصال أثناء التجهيز. حاول مرة أخرى.');
    case 'unreadable': return text('This phone could not open the file. Send a photo of the page instead, or add the dishes yourself.', 'تعذّر على هذا الهاتف فتح الملف. أرسل صورة للصفحة أو أضف الأصناف بنفسك.');
    case 'old-browser': return text('This phone is too old to read menus. Open this page on another phone or a computer, or add the dishes yourself.', 'هذا الهاتف لا يدعم قراءة القوائم. افتح الصفحة على هاتف آخر أو كمبيوتر، أو أضف الأصناف بنفسك.');
    default: return text('Reading the menu did not work on this phone. Try again, use a computer, or add the dishes yourself.', 'لم تنجح قراءة القائمة على هذا الهاتف. حاول مرة أخرى أو استخدم كمبيوتر أو أضف الأصناف بنفسك.');
  }
}

function dishProblem(problem: DishProblem, text: Text): string {
  switch (problem) {
    case 'name': return text('Write the name.', 'اكتب الاسم.');
    case 'price': return text('Write the price in whole pounds.', 'اكتب السعر بالجنيه بدون كسور.');
    case 'size': return text('Give each size its own name.', 'اكتب اسمًا مختلفًا لكل حجم.');
    case 'twice': return text('This dish is in the section twice.', 'هذا الصنف مكرر في القسم.');
    case 'step': return text('The sizes are too far apart. Make them separate dishes.', 'الفرق بين الأحجام كبير. اجعلها أصنافًا منفصلة.');
    default: return text('We are not sure we read this right.', 'لسنا متأكدين من قراءة هذا الصنف.');
  }
}

/** The switch in the database. Off, or not there yet: nothing changes on the page. */
function useSwitchedOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void createSupabaseBrowserClient().from('platform_settings').select('value').eq('key', 'menu_reading').maybeSingle()
      .then(({ data }) => { if (!cancelled) setOn((data as { value: unknown } | null)?.value === true); }, () => undefined);
    return () => { cancelled = true; };
  }, []);
  return on;
}

interface Props {
  restaurantId: string;
  /** Customers can already see this restaurant. */
  visible: boolean;
  /** Dishes are there already, so nothing starts without a tap. */
  hasMenu: boolean;
  /** How many dishes wait for the owner to confirm them. */
  onToConfirm?: (dishes: number) => void;
  onConfirmed: () => void;
}

export function MenuReading(props: Props) {
  const on = useSwitchedOn();
  return on ? <Reading key={props.restaurantId} {...props} /> : null;
}

function Reading({ restaurantId, visible, hasMenu, onToConfirm, onConfirmed }: Props) {
  const { text } = useMerchantLanguage();
  const queue = useMenuQueue(restaurantId);
  const { files, sending } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const [draft, setDraft] = useState<MenuDraft | null>(null);
  const [ready, setReady] = useState(false);
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<(Progress & { file: number; files: number }) | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [brokeOff, setBrokeOff] = useState(false);
  const [compared, setCompared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(0);
  const [kept, setKept] = useState(true);
  const alive = useRef(true);
  const reading = useRef(false);
  const started = useRef(false);

  useEffect(() => {
    alive.current = true;
    setDraft(loadMenuDraft(browserStore, restaurantId));
    setBrokeOff(readingBrokeOff(browserStore, restaurantId));
    setReady(true);
    return () => { alive.current = false; };
  }, [restaurantId]);

  const waiting = useMemo(() => (files ?? []).filter(file => !file.used && !draft?.files.includes(file.id)), [files, draft]);
  // A list made from a file that is gone, or that the team already used, is out of date.
  // After a lost response the files may already be marked used. The same request can still be retried.
  const pending = !!draft?.pending;
  const stale = !!draft && !pending && files !== null && draft.files.some(id => !files.some(file => file.id === id && !file.used));

  const keep = useCallback((next: MenuDraft | null) => {
    setDraft(next);
    setCompared(false); // A changed list has to be compared again.
    setKept(saveMenuDraft(browserStore, restaurantId, next));
  }, [restaurantId]);

  const read = useCallback(async (list: readonly MenuFile[], from: MenuDraft | null) => {
    if (reading.current || from?.pending) return;
    reading.current = true;
    setError(null); setNotes([]); setSaved(0); setBrokeOff(false);
    markReading(browserStore, restaurantId, true);
    let next = from;
    const said: string[] = [];
    try {
      for (const [index, file] of list.entries()) {
        const tell = (now: Progress) => { if (alive.current) setProgress({ ...now, file: index + 1, files: list.length }); };
        tell({ stage: 'loading', part: 0, page: 1, pages: 1 });
        const { data, error: failed } = await createSupabaseBrowserClient().storage.from(MENU_BUCKET).download(file.storage_path);
        if (failed || !data) throw new MenuReadError('download');
        const found = await readMenuFile(data, file.kind, tell);
        if (!alive.current) return;
        const added = addFound(next, file.id, found.sections);
        next = added.draft;
        keep(next);
        setPictures(old => ({ ...old, ...added.pictures }));
        if (found.pagesUnclear) said.push(text(`The writing in file ${index + 1} is too decorative or blurred to read safely, so ${found.sections.length ? 'some pages are left out' : 'no dishes were made from it'}. Send a plainer or sharper copy, or add those dishes yourself.`, `الكتابة في الملف ${index + 1} مزخرفة أو غير واضحة ولا يمكن قراءتها بأمان، لذلك ${found.sections.length ? 'لم تُقرأ بعض الصفحات' : 'لم ننشئ منه أصنافًا'}. أرسل نسخة أوضح أو أضف هذه الأصناف بنفسك.`));
        else if (!found.sections.length) said.push(text(`We found no prices in file ${index + 1}. Send a sharper, straighter photo, or add those dishes yourself.`, `لم نجد أسعارًا في الملف ${index + 1}. أرسل صورة أوضح ومستقيمة أو أضف هذه الأصناف بنفسك.`));
        if (found.pagesLeftOut) said.push(text(`File ${index + 1} is long. The last ${found.pagesLeftOut} pages are not read.`, `الملف ${index + 1} طويل. لم تُقرأ آخر ${found.pagesLeftOut} صفحات.`));
      }
    } catch (problem) {
      if (alive.current) setError(readProblem(problem instanceof MenuReadError ? problem.problem : 'reading', text));
    } finally {
      markReading(browserStore, restaurantId, false);
      reading.current = false;
      if (alive.current) { setProgress(null); setNotes(said); }
    }
  }, [keep, restaurantId, text]);

  // The first list makes itself, once the files are here. Not on a phone that
  // broke off last time, and not when the owner is saving data.
  const thrifty = typeof navigator !== 'undefined' && (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
  const auto = ready && !draft && !hasMenu && !brokeOff && !thrifty && !sending.length && waiting.length > 0 && canReadMenus();
  useEffect(() => {
    if (!auto || started.current) return;
    started.current = true;
    void read(waiting, null);
  }, [auto, read, waiting]);

  const problems = useMemo(() => (draft ? problemsOf(draft) : new Map<string, DishProblem>()), [draft]);
  const count = draft ? countDishes(draft) : 0;
  const report = useRef(onToConfirm);
  useEffect(() => { report.current = onToConfirm; }, [onToConfirm]);
  useEffect(() => { report.current?.(stale ? 0 : count); }, [stale, count]);
  const change = (id: string, how: (dish: DraftDish) => DraftDish | null) => { if (draft && !pending) keep(changeDish(draft, id, how)); };

  async function confirm() {
    if (!draft || problems.size || saving || (!draft.pending && (!compared || stale))) return;
    // The server identifies a confirmation by request alone. A fresh approval (even
    // from a pre-upgrade draft or another tab) must never reuse an earlier request.
    const labels = draft.pending ?? { section: text('Menu', 'القائمة'), size: text('Size', 'الحجم') };
    const submitted = draft.pending ? draft : { ...draft, request: crypto.randomUUID(), pending: labels };
    if (!draft.pending && !saveMenuDraft(browserStore, restaurantId, submitted)) {
      setKept(false);
      return;
    }
    setDraft(submitted);
    setKept(true);
    setSaving(true);
    setError(null);
    let result;
    try {
      result = await createSupabaseBrowserClient().rpc('confirm_read_menu', {
        p_request: submitted.request, p_restaurant_id: restaurantId, p_dishes: confirmedDishes(submitted, labels.section),
        p_file_ids: submitted.files, p_size_name: labels.size,
      });
    } catch {
      // A transport exception says nothing about whether the transaction committed.
      return;
    } finally {
      if (alive.current) setSaving(false);
    }
    if (!alive.current) return;
    const { data, error: failed } = result;
    if (!failed) {
      if (data !== count) {
        setError(text('The saved count could not be verified. Check your menu before trying again.', 'تعذّر التحقق من عدد الأصناف المحفوظة. راجع قائمتك قبل المحاولة مرة أخرى.'));
        return;
      }
      // A restored draft skips auto-reading. Don't start it now while the queue still shows unused files.
      started.current = true;
      setSaved(data);
      setPictures({});
      keep(null);
      void queue.load();
      onConfirmed();
      return;
    }

    if (/^(MANAGER_REQUIRED|AUTHENTICATION_REQUIRED)\b/.test(failed.message)) {
      setError(text('Sign back in as the owner or manager and retry this confirmation.', 'سجّل الدخول مجددًا بصفتك مالكًا أو مديرًا ثم أعد التأكيد.'));
      return;
    }

    // These database errors reject the whole import. Network errors and unknown
    // replies keep the exact same list locked, including across a page reload.
    if (!/^(CSV_IMPORT_INVALID|MENU_FILE_USED|INVALID_MENU|INVALID_MODIFIER_(GROUP|LIMITS|OPTION)|TOO_MANY_DEFAULTS)\b/.test(failed.message)) return;
    keep({ ...submitted, pending: undefined });
    if (failed.message.startsWith('MENU_FILE_USED')) void queue.load();
    const line = /row (\d+)/.exec(failed.message)?.[1];
    const dish = line ? submitted.sections.flatMap(section => section.dishes)[Number(line) - 2]?.name : undefined;
    setError(failed.message.includes('already exists') && dish ? text(`“${dish}” is already on your menu. Remove it from this list and confirm again. Nothing was saved.`, `«${dish}» موجود في قائمتك بالفعل. احذفه من هنا ثم أكد مرة أخرى. لم يُحفظ شيء.`)
      : failed.message.startsWith('MENU_FILE_USED') ? text('A file is missing or has already been used. Check your menu before adding dishes.', 'أحد الملفات غير موجود أو استُخدم بالفعل. راجع قائمتك قبل إضافة أصناف.')
        : dish ? text(`Check “${dish}”. Nothing was saved.`, `راجع «${dish}». لم يُحفظ شيء.`)
          : text('Check the dishes and sizes, then confirm again. Nothing was saved.', 'راجع الأصناف والأحجام ثم أكد مرة أخرى. لم يُحفظ شيء.'));
  }

  if (!ready || (files === null && !pending)) return null;
  if (progress) {
    const whole = progress.pages > 1 ? ((progress.page - 1 + progress.part) / progress.pages) : progress.part;
    return (
      <div role="status" className="rounded-xl bg-bgsoft p-3">
        <p className="font-bold">{progress.stage === 'loading' ? text('Getting ready to read your menu…', 'جارٍ التجهيز لقراءة قائمتك…')
          : text(`Reading file ${progress.file} of ${progress.files}…`, `جارٍ قراءة الملف ${progress.file} من ${progress.files}…`)}</p>
        <progress className="mt-2 w-full" max={100} value={Math.round(whole * 100)} aria-label={text('Reading the menu', 'قراءة القائمة')} />
        <p className="mt-1 text-ink2">{text('Keep this page open. You check every price before customers see anything.', 'اترك هذه الصفحة مفتوحة. ستراجع كل سعر قبل أن يراه العملاء.')}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {saved > 0 && <p role="status" className="rounded-xl bg-greensoft p-3 font-bold text-green">{text(`Confirmed. ${saved} dishes are on your menu.`, `تم التأكيد. عدد الأصناف في قائمتك: ${saved}.`)}</p>}
      {brokeOff && !draft && <p className="rounded-xl bg-amber-50 p-3 text-amber-800">{text('Reading stopped halfway last time. If it stops again, open this page on a computer or a newer phone, or add the dishes yourself.', 'توقفت القراءة في المرة السابقة. إذا تكرر ذلك فافتح الصفحة على كمبيوتر أو هاتف أحدث، أو أضف الأصناف بنفسك.')}</p>}
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-red">{error}</p>}
      {notes.map(note => <p key={note} className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">{note}</p>)}

      {!pending && waiting.length > 0 && !sending.length && (
        <div>
          <button type="button" className="min-h-12 w-full rounded-xl bg-sea px-4 py-3 font-semibold text-white" onClick={() => void read(waiting, stale ? null : draft)}>
            {draft && !stale ? text(`Read ${waiting.length} more ${waiting.length === 1 ? 'file' : 'files'}`, `اقرأ الملفات الجديدة (${waiting.length})`) : text('Make my dishes from these files', 'أنشئ أصنافي من هذه الملفات')}
          </button>
          <p className="mt-1 text-ink2">{text(`Downloads about ${DOWNLOAD_MB} MB the first time.`, `يحمّل حوالي ${DOWNLOAD_MB} ميجابايت في المرة الأولى.`)}</p>
        </div>
      )}

      {draft && stale && (
        <div className="rounded-xl bg-amber-50 p-3 text-amber-800">
          <p>{text('The files behind this list have changed, so it can no longer be confirmed.', 'تغيّرت الملفات التي أُنشئت منها هذه القائمة، لذلك لا يمكن تأكيدها.')}</p>
          <button type="button" className={`${quiet} mt-2`} onClick={() => keep(null)}>{text('Clear the list', 'امسح القائمة')}</button>
        </div>
      )}

      {draft && !stale && count === 0 && !notes.length && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">{text('We could not read dishes from your files. Our team makes them, or add them yourself.', 'لم نتمكن من قراءة الأصناف من ملفاتك. سيضيفها فريقنا، أو أضفها بنفسك.')}</p>
      )}
      {draft && !stale && count > 0 && (
        <section aria-label={text('Dishes from your menu', 'أصناف قائمتك')} className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-extrabold">{text(`We found ${count} dishes`, `وجدنا ${count} صنفًا`)}</h2>
            {pending && !saving && <p className="text-ink2">{text('Prices are locked until you retry confirmation below.', 'الأسعار مقفلة حتى تعيد التأكيد في نهاية القائمة.')}</p>}
            {!pending && <p className="text-ink2">{problems.size
              ? text(`${problems.size} need you, marked in yellow. Then compare every price with your menu.`, `${problems.size} تحتاج مراجعتك، وهي بالأصفر. ثم قارن كل سعر بقائمتك.`)
              : text('Compare every price with your menu, then confirm at the end of the list.', 'قارن كل سعر بقائمتك ثم أكد في نهاية القائمة.')}</p>}
            {!kept && <p role="alert" className="mt-1 text-red">{text('This browser cannot keep the list. Allow site storage or free up space before confirming.', 'لا يمكن لهذا المتصفح حفظ القائمة. اسمح بتخزين بيانات الموقع أو وفّر مساحة قبل التأكيد.')}</p>}
          </div>
          {draft.sections.map(section => (
            <fieldset key={section.id} disabled={pending} className="flex flex-col gap-2">
              <legend className="sr-only">{section.name || text('Section', 'قسم')}</legend>
              <input dir="auto" aria-label={text('Section name', 'اسم القسم')} className={`${field} border-line bg-bgsoft font-bold`} maxLength={120} value={section.name} placeholder={text('Section name', 'اسم القسم')}
                onChange={event => !pending && keep({ ...draft, sections: draft.sections.map(s => (s.id === section.id ? { ...s, name: event.target.value } : s)) })} />
              {section.dishes.map(dish => (
                <DishRow key={dish.id} dish={dish} problem={problems.get(dish.id) ?? null} picture={pictures[dish.id]} text={text} change={how => change(dish.id, how)} />
              ))}
            </fieldset>
          ))}
          {count > MAX_DISHES && <p role="alert" className="text-red">{text(`Up to ${MAX_DISHES} dishes fit in one go. Remove some and add them later.`, `الحد الأقصى ${MAX_DISHES} صنف في المرة الواحدة. احذف بعضها وأضفها لاحقًا.`)}</p>}
          {pending && !saving && (
            <p role="alert" className="rounded-xl bg-amber-50 p-3 text-amber-800">
              {text('Your list is still here. The dishes may already be saved. Retry with the same prices to confirm them once. You can edit prices in your menu afterwards.', 'قائمتك ما زالت هنا. قد تكون الأصناف حُفظت بالفعل. أعد التأكيد بنفس الأسعار دون تكرار الأصناف. يمكنك تعديل الأسعار في قائمتك بعد ذلك.')}
            </p>
          )}
          {!pending && <label className="flex items-start gap-3 rounded-xl border border-line p-3 font-semibold">
            <input type="checkbox" className="mt-1 h-5 w-5" checked={compared} disabled={problems.size > 0} onChange={event => setCompared(event.target.checked)} />
            {text('I compared every price with my menu', 'قارنت كل سعر بقائمتي')}
          </label>}
          {!pending && <p className="text-ink2">{problems.size > 0 ? text(`First settle the ${problems.size} in yellow.`, `راجع أولًا الأصناف بالأصفر (${problems.size}).`)
            : visible ? text('Your restaurant is already visible, so customers see these dishes as soon as you confirm.', 'مطعمك ظاهر بالفعل، لذلك يرى العملاء هذه الأصناف فور التأكيد.')
              : text('You can still change dishes and prices after you confirm.', 'يمكنك تعديل الأصناف والأسعار بعد التأكيد.')}</p>}
          <button type="button" disabled={(!pending && !compared) || problems.size > 0 || saving || count > MAX_DISHES} onClick={() => void confirm()}
            className="min-h-12 rounded-xl bg-accent px-4 py-3 font-bold text-white disabled:opacity-50">
            {saving ? text('Saving…', 'جارٍ الحفظ…') : pending ? text('Retry confirmation', 'أعد التأكيد') : text(`Confirm ${count} dishes`, `أكد ${count} صنفًا`)}
          </button>
          {!pending && <button type="button" className="min-h-11 underline" onClick={() => { if (window.confirm(text('Throw this list away? Your files stay.', 'هل تريد مسح هذه القائمة؟ ستبقى ملفاتك.'))) { setPictures({}); keep(null); started.current = true; } }}>
            {text('Throw this list away', 'امسح هذه القائمة')}
          </button>}
        </section>
      )}
    </div>
  );
}

function DishRow({ dish, problem, picture, text, change }: { dish: DraftDish; problem: DishProblem | null; picture: string | undefined; text: Text; change: (how: (dish: DraftDish) => DraftDish | null) => void }) {
  const several = dish.prices.length > 1;
  const name = dish.name || text('this dish', 'هذا الصنف');
  const mark = (doubt: boolean) => (doubt ? 'border-amber bg-amber-50' : 'border-line bg-white');
  const setPrice = (index: number, patch: Partial<DraftDish['prices'][number]>) => change(d => ({ ...d, prices: d.prices.map((price, i) => (i === index ? { ...price, ...patch } : price)) }));
  return (
    <div className={`flex flex-col gap-2 rounded-xl border p-3 ${problem ? 'border-amber' : 'border-line'}`} data-problem={problem ?? undefined}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a strip cut from the owner's own photo, only in memory */}
      {picture && <img src={picture} alt={text(`${name} on your menu`, `${name} في قائمتك`)} className="max-h-24 w-full rounded-lg border border-line object-contain" />}
      <div className="flex items-start gap-2">
        <input dir="auto" aria-label={text('Dish name', 'اسم الصنف')} maxLength={160} className={`${field} ${mark(dish.checkName || !dish.name.trim())}`} value={dish.name}
          onChange={event => change(d => ({ ...d, name: event.target.value, checkName: false }))} />
        {!several && dish.prices.map((price, i) => (
          <label key={i} className="flex shrink-0 items-center gap-1">
            <input inputMode="numeric" dir="ltr" aria-label={text(`Price of ${name}`, `سعر ${name}`)} maxLength={5} className={`${field} !w-20 text-center font-bold tabular-nums ${mark(price.check || !price.value)}`} value={price.value}
              onChange={event => setPrice(i, { value: event.target.value, check: false })} />
            <span className="text-ink2">{text('EGP', 'ج.م')}</span>
          </label>
        ))}
      </div>
      {several && (
        <ul className="flex flex-col gap-1">
          {dish.prices.map((price, i) => (
            <li key={i} className="flex items-center gap-2">
              <input dir="auto" aria-label={text(`Size ${i + 1} of ${name}`, `الحجم ${i + 1} من ${name}`)} maxLength={40} placeholder={text('Size', 'الحجم')} className={`${field} ${mark(!price.label.trim())}`} value={price.label}
                onChange={event => setPrice(i, { label: event.target.value })} />
              <input inputMode="numeric" dir="ltr" aria-label={text(`Price ${i + 1} of ${name}`, `السعر ${i + 1} من ${name}`)} maxLength={5} className={`${field} !w-20 shrink-0 text-center font-bold tabular-nums ${mark(price.check || !price.value)}`} value={price.value}
                onChange={event => setPrice(i, { value: event.target.value, check: false })} />
              <span className="shrink-0 text-ink2">{text('EGP', 'ج.م')}</span>
              <button type="button" className="min-h-11 shrink-0 px-2 underline" aria-label={text(`Remove size ${i + 1} of ${name}`, `حذف الحجم ${i + 1} من ${name}`)} onClick={() => change(d => ({ ...d, prices: d.prices.filter((_, at) => at !== i) }))}>{text('Remove', 'حذف')}</button>
            </li>
          ))}
        </ul>
      )}
      {dish.description && (
        <input dir="auto" aria-label={text(`Description of ${name}`, `وصف ${name}`)} maxLength={1000} className={`${field} border-line bg-white text-sm`} value={dish.description} onChange={event => change(d => ({ ...d, description: event.target.value }))} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-amber-800">{problem && dishProblem(problem, text)}</p>
        <span className="flex gap-2">
          {problem === 'check' && (
            <button type="button" className={quiet} aria-label={text(`${name} is right`, `${name} صحيح`)} onClick={() => change(d => ({ ...d, checkName: false, prices: d.prices.map(price => ({ ...price, check: false })) }))}>{text('It is right', 'صحيح')}</button>
          )}
          <button type="button" className="min-h-11 px-2 underline" aria-label={text(`Remove ${name}`, `حذف ${name}`)} onClick={() => change(() => null)}>{text('Remove', 'حذف')}</button>
        </span>
      </div>
    </div>
  );
}
