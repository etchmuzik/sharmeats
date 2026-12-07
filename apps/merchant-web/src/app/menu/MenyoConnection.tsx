'use client';
/**
 * Menyo connection panel on the menu page.
 *
 * Restaurants that also run Menyo (menyo.pro) can connect with a one-time
 * code from Menyo, import their Menyo menu after reviewing every change, keep
 * it in sync automatically, and see SharmEats orders on Menyo's kitchen
 * screens. All of it goes through the `menyo-merchant` edge function; the
 * Menyo key never reaches the browser. Hidden entirely until SharmEats ops
 * switches the integration on, unless a connection already exists.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  changeCount,
  formatPairingInput,
  isCompletePairingCode,
  linkState,
  menyoErrorCode,
  menyoErrorMessage,
  type LinkState,
  type MenyoDiff,
} from '@/lib/menyo';
import { useMerchantLanguage } from '../MerchantLanguage';
import { useToast } from '../Toast';

interface LinkRow {
  menyo_place_name: string | null;
  menyo_place_currency: string | null;
  status: string;
  orders_enabled: boolean;
  menu_sharing_enabled: boolean;
  auto_sync: boolean;
  last_synced_at: string | null;
  last_sync_error: string | null;
  connected_at: string;
}
interface Status { enabled: boolean; configured: boolean; link: LinkRow | null }
interface Preview {
  currency: string;
  rate: number;
  placeName: string;
  diff: MenyoDiff;
  warnings: { kind: string; message: string }[];
  /** Identifies exactly the menu reviewed; apply is refused if Menyo changed since. */
  fingerprint: string;
}

type Call = { ok: true; data: any } | { ok: false; payload: unknown };

function useMenyo(restaurantId: string) {
  const call = useCallback(
    async (action: string, extra: Record<string, unknown> = {}): Promise<Call> => {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.functions.invoke('menyo-merchant', { body: { action, restaurantId, ...extra } });
      if (!error) return { ok: true, data };
      let payload: unknown = null;
      try {
        payload = await (error as { context?: Response }).context?.json();
      } catch {
        payload = null;
      }
      return { ok: false, payload };
    },
    [restaurantId],
  );
  return call;
}

function relative(iso: string | null, ar: boolean): string {
  if (!iso) return ar ? 'لم تتم بعد' : 'Never';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return ar ? 'الآن' : 'just now';
  if (minutes < 60) return ar ? `منذ ${minutes} د` : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return ar ? `منذ ${hours} س` : `${hours} h ago`;
  return new Date(iso).toLocaleDateString(ar ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short' });
}

function MenyoMark({ size = 36 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-[28%] bg-gradient-to-br from-[#3b82f6] to-[#4f46e5] font-black text-white shadow-sm"
      style={{ width: size, height: size, fontSize: size * 0.5 }}
    >
      M
    </span>
  );
}

export function MenyoConnection({
  restaurantId,
  canManage,
  onMenuChanged,
}: {
  restaurantId: string;
  canManage: boolean;
  onMenuChanged?: () => void;
}) {
  const { text } = useMerchantLanguage();
  const { toast } = useToast();
  const call = useMenyo(restaurantId);
  const [status, setStatus] = useState<Status | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await call('status');
    if (res.ok) {
      setStatus(res.data as Status);
      setLoadFailed(false);
    } else {
      // Keep what is on screen; with nothing yet, say so rather than vanish
      // (a connected restaurant would lose its auto-sync and disconnect controls).
      setLoadFailed(true);
    }
  }, [call]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!status) {
    if (loadFailed) {
      return (
        <section role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4">
          <span className="flex items-center gap-3 text-xs text-ink2">
            <MenyoMark size={28} />
            {text('Could not load your Menyo connection.', 'تعذر تحميل حالة الربط مع منيو.')}
          </span>
          <button
            type="button"
            onClick={() => {
              setLoadFailed(false);
              void load();
            }}
            className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-bg"
          >
            {text('Try again', 'حاول مرة أخرى')}
          </button>
        </section>
      );
    }
    return <div className="mb-4 h-24 animate-pulse rounded-2xl border border-line bg-white" aria-hidden="true" />;
  }
  const state: LinkState = linkState(status.link);
  const connected = state !== 'none' && state !== 'revoked';
  if (!status.enabled && !connected) return null;
  const link = status.link;

  const toggleAutoSync = async () => {
    if (!link || autoSaving) return;
    const next = !link.auto_sync;
    setAutoSaving(true);
    setStatus({ ...status, link: { ...link, auto_sync: next } });
    const { error } = await createSupabaseBrowserClient().rpc('set_menyo_auto_sync', { p_restaurant_id: restaurantId, p_enabled: next });
    setAutoSaving(false);
    if (error) {
      setStatus({ ...status, link: { ...link, auto_sync: !next } });
      toast(text('Could not change auto-sync. Try again.', 'تعذر تغيير المزامنة التلقائية. حاول مرة أخرى.'), 'error');
    } else {
      toast(next ? text('Menu syncs from Menyo every 15 minutes', 'ستتم مزامنة القائمة من منيو كل 15 دقيقة') : text('Auto-sync off', 'تم إيقاف المزامنة التلقائية'), 'success');
    }
  };

  const chip: Record<LinkState, { label: string; className: string }> = {
    live: { label: text('Connected', 'متصل'), className: 'bg-greensoft text-green' },
    paused: { label: text('Paused on Menyo', 'متوقف من منيو'), className: 'bg-amber-50 text-amber' },
    orders_off: { label: text('Orders off on Menyo', 'الطلبات متوقفة في منيو'), className: 'bg-amber-50 text-amber' },
    menu_off: { label: text('Menu sharing off', 'مشاركة القائمة متوقفة'), className: 'bg-amber-50 text-amber' },
    revoked: { label: text('Disconnected', 'غير متصل'), className: 'bg-bgsoft text-ink3' },
    none: { label: text('Not connected', 'غير متصل'), className: 'bg-bgsoft text-ink3' },
  };

  return (
    <section className="mb-4 overflow-hidden rounded-2xl border border-line bg-white" aria-labelledby="menyo-heading">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <MenyoMark />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="menyo-heading" className="text-sm font-bold text-ink">Menyo</h2>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${chip[state].className}`}>{chip[state].label}</span>
            </div>
            <p className="mt-0.5 truncate text-xs text-ink3">
              {connected && link
                ? text(
                    `Linked to ${link.menyo_place_name ?? 'your Menyo venue'} · last menu sync ${relative(link.last_synced_at, false)}`,
                    `مرتبط بـ ${link.menyo_place_name ?? 'مطعمك على منيو'} · آخر مزامنة ${relative(link.last_synced_at, true)}`,
                  )
                : text(
                    'Use Menyo for your menu and kitchen? Connect to import your menu and get SharmEats orders on Menyo.',
                    'تستخدم منيو لقائمتك ومطبخك؟ اربط الحساب لاستيراد القائمة واستقبال طلبات شارم إيتس على منيو.',
                  )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!connected && canManage && (
            <button
              type="button"
              onClick={() => setConnectOpen(true)}
              disabled={!status.enabled}
              className="rounded-lg bg-accent px-3 py-2 text-xs font-bold text-white transition hover:bg-accentdark active:scale-[0.98] disabled:opacity-50"
            >
              {text('Connect Menyo', 'ربط منيو')}
            </button>
          )}
          {!connected && !canManage && (
            <span className="text-xs text-ink3">{text('An owner or manager can connect Menyo.', 'يمكن للمالك أو المدير ربط منيو.')}</span>
          )}
          {connected && (
            <button
              type="button"
              onClick={() => setReviewOpen(true)}
              disabled={!status.enabled || state === 'menu_off' || state === 'paused'}
              className="rounded-lg bg-accent px-3 py-2 text-xs font-bold text-white transition hover:bg-accentdark active:scale-[0.98] disabled:opacity-50"
            >
              {text('Sync menu from Menyo', 'مزامنة القائمة من منيو')}
            </button>
          )}
        </div>
      </div>

      {connected && link && (
        <div className="grid gap-3 border-t border-line bg-bg/60 px-4 py-3 sm:grid-cols-[1fr_auto] sm:items-center">
          <div className="space-y-1 text-xs text-ink2">
            {link.last_sync_error && (
              <p role="alert" className="rounded-lg border-l-2 border-red bg-redsoft px-3 py-2 text-red">
                {text('Last sync failed: ', 'فشلت آخر مزامنة: ')}
                {link.last_sync_error.replace(/^[A-Z_]+:\s*/, '')}
              </p>
            )}
            <p>
              {text(
                'Menyo is the source for synced dishes: name, price, description, photo and availability. Edit them on Menyo. Dishes you add here stay yours. Halal and allergen tags you set here are kept.',
                'منيو هو المصدر للأطباق المتزامنة: الاسم والسعر والوصف والصورة والتوفر. عدّلها من منيو. الأطباق التي تضيفها هنا تبقى لك، وتبقى علامات الحلال والحساسية التي تضعها هنا.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink2">
              <button
                type="button"
                role="switch"
                aria-checked={link.auto_sync}
                disabled={!canManage || autoSaving}
                onClick={() => void toggleAutoSync()}
                className={`relative h-5 w-9 rounded-full transition disabled:opacity-50 ${link.auto_sync ? 'bg-green' : 'bg-line'}`}
              >
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${link.auto_sync ? 'left-[18px] rtl:left-0.5' : 'left-0.5 rtl:left-[18px]'}`} />
              </button>
              {text('Auto-sync every 15 min', 'مزامنة تلقائية كل 15 دقيقة')}
            </label>
            {canManage && (
              <button
                type="button"
                onClick={() => setConfirmDisconnect(true)}
                className="rounded-lg px-2 py-1.5 text-xs font-semibold text-ink3 transition hover:bg-redsoft hover:text-red"
              >
                {text('Disconnect', 'إلغاء الربط')}
              </button>
            )}
          </div>
        </div>
      )}

      {connectOpen && (
        <ConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnected={async (placeName) => {
            setConnectOpen(false);
            await load();
            toast(text(`Connected to ${placeName} on Menyo`, `تم الربط مع ${placeName} على منيو`), 'success');
            setReviewOpen(true);
          }}
          call={call}
        />
      )}
      {reviewOpen && (
        <ReviewDialog
          call={call}
          canApply={canManage}
          onClose={() => setReviewOpen(false)}
          onApplied={async (summary) => {
            setReviewOpen(false);
            await load();
            onMenuChanged?.();
            const n = Number(summary.itemsCreated ?? 0) + Number(summary.itemsUpdated ?? 0) + Number(summary.itemsAdopted ?? 0) + Number(summary.itemsRetired ?? 0);
            toast(text(`Menu synced · ${n} dishes updated`, `تمت المزامنة · تم تحديث ${n} طبق`), 'success');
          }}
        />
      )}
      {confirmDisconnect && (
        <DisconnectDialog
          placeName={link?.menyo_place_name ?? 'Menyo'}
          onClose={() => setConfirmDisconnect(false)}
          onConfirm={async () => {
            const res = await call('disconnect');
            setConfirmDisconnect(false);
            if (res.ok) {
              await load();
              if (res.data?.menyoNotified === false) {
                toast(
                  text(
                    'Disconnected here. Menyo could not be told, so ask the venue to disconnect on Menyo too.',
                    'تم إلغاء الربط هنا. تعذر إبلاغ منيو، لذا اطلب من المطعم إلغاء الربط على منيو أيضًا.',
                  ),
                  'success',
                );
              } else {
                toast(text('Disconnected from Menyo', 'تم إلغاء الربط مع منيو'), 'success');
              }
            } else {
              toast(menyoErrorMessage(res.payload, text('Could not disconnect. Try again.', 'تعذر إلغاء الربط.')), 'error');
            }
          }}
        />
      )}
    </section>
  );
}

// ───────────────────────────── Dialog shell ─────────────────────────────

function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { direction } = useMerchantLanguage();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      dir={direction}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
      className={`w-[calc(100%-2rem)] ${wide ? 'max-w-2xl' : 'max-w-md'} rounded-2xl border border-line bg-white p-0 text-ink shadow-2xl backdrop:bg-ink/40 backdrop:backdrop-blur-sm`}
      aria-label={title}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h3 className="text-sm font-bold">{title}</h3>
        <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-lg leading-none text-ink3 hover:bg-bg" aria-label="Close">
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

// ───────────────────────────── Connect ─────────────────────────────

function ConnectDialog({ call, onClose, onConnected }: { call: ReturnType<typeof useMenyo>; onClose: () => void; onConnected: (placeName: string) => void }) {
  const { text } = useMerchantLanguage();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete = isCompletePairingCode(code);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    const res = await call('connect', { code });
    setBusy(false);
    if (res.ok) onConnected(res.data?.place?.name ?? 'Menyo');
    else setError(menyoErrorMessage(res.payload, text('Could not connect. Try again.', 'تعذر الربط. حاول مرة أخرى.')));
  };

  return (
    <Dialog title={text('Connect Menyo', 'ربط منيو')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4 px-5 py-4">
        <ol className="space-y-1.5 text-xs text-ink2">
          <li>1. {text('On Menyo, open Settings → SharmEats and press “Generate connection code”.', 'في منيو، افتح الإعدادات ← SharmEats واضغط "إنشاء رمز الربط".')}</li>
          <li>2. {text('Type the code below. It works once and expires after 10 minutes.', 'اكتب الرمز أدناه. يعمل مرة واحدة وينتهي بعد 10 دقائق.')}</li>
        </ol>
        <div>
          <label htmlFor="menyo-code" className="text-xs font-bold text-ink">{text('Connection code', 'رمز الربط')}</label>
          <input
            id="menyo-code"
            dir="ltr"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            value={code}
            onChange={(e) => {
              setCode(formatPairingInput(e.target.value));
              setError(null);
            }}
            placeholder="MENYO-XXXX-XXXX"
            aria-invalid={!!error}
            aria-describedby={error ? 'menyo-code-error' : undefined}
            className="mt-1.5 w-full rounded-xl border border-line bg-bg px-4 py-3 text-center font-mono text-xl font-bold tracking-[0.14em] text-ink outline-none transition focus:border-accent focus:bg-white focus:ring-2 focus:ring-accentsoft"
          />
          {error && (
            <p id="menyo-code-error" role="alert" className="mt-2 text-xs font-semibold text-red">{error}</p>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-ink3">
          {text(
            'Connecting shares your SharmEats order tickets with your Menyo kitchen screens (dishes, notes and times only, never customer details) and lets you import your Menyo menu.',
            'الربط يشارك تذاكر طلبات شارم إيتس مع شاشات مطبخك على منيو (الأطباق والملاحظات والأوقات فقط، دون بيانات العملاء) ويتيح استيراد قائمتك من منيو.',
          )}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold text-ink3 hover:bg-bg">
            {text('Cancel', 'إلغاء')}
          </button>
          <button
            type="submit"
            disabled={!complete || busy}
            className="rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white transition hover:bg-accentdark active:scale-[0.98] disabled:opacity-50"
          >
            {busy ? text('Connecting…', 'جارٍ الربط…') : text('Connect', 'ربط')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// ───────────────────────────── Review & apply ─────────────────────────────

function DiffGroup({ title, count, tone, children }: { title: string; count: number; tone: 'green' | 'amber' | 'red' | 'ink'; children: React.ReactNode }) {
  const [open, setOpen] = useState(count > 0 && count <= 6);
  if (count === 0) return null;
  const dot = { green: 'bg-green', amber: 'bg-amber', red: 'bg-red', ink: 'bg-ink3' }[tone];
  return (
    <div className="rounded-xl border border-line">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between px-3 py-2.5 text-start">
        <span className="flex items-center gap-2 text-xs font-bold text-ink">
          <span className={`h-2 w-2 rounded-full ${dot}`} />
          {title}
        </span>
        <span className="flex items-center gap-2">
          <span className="rounded-full bg-bg px-2 py-0.5 text-[11px] font-bold tabular-nums text-ink2">{count}</span>
          <span className={`text-ink3 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true">⌄</span>
        </span>
      </button>
      {open && <ul className="max-h-48 space-y-1 overflow-auto border-t border-line px-3 py-2 text-xs text-ink2">{children}</ul>}
    </div>
  );
}

function ReviewDialog({
  call,
  canApply,
  onClose,
  onApplied,
}: {
  call: ReturnType<typeof useMenyo>;
  canApply: boolean;
  onClose: () => void;
  onApplied: (summary: Record<string, unknown>) => void;
}) {
  const { text } = useMerchantLanguage();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await call('preview');
      if (cancelled) return;
      if (res.ok) setPreview(res.data as Preview);
      else setError(menyoErrorMessage(res.payload, text('Could not read the menu from Menyo.', 'تعذر قراءة القائمة من منيو.')));
    })();
    return () => {
      cancelled = true;
    };
  }, [call, text, previewKey]);

  const apply = async () => {
    if (!preview) return;
    setApplying(true);
    setError(null);
    const res = await call('apply', { fingerprint: preview.fingerprint });
    setApplying(false);
    if (res.ok) {
      onApplied((res.data?.summary ?? {}) as Record<string, unknown>);
    } else if (menyoErrorCode(res.payload) === 'MENU_CHANGED') {
      // Nothing was applied: show the new diff so the manager reviews it first.
      setNotice(text(
        "Menyo's menu changed while you were reviewing. Here are the latest changes; nothing was applied yet.",
        'تغيّرت قائمة منيو أثناء المراجعة. هذه أحدث التغييرات، ولم يُطبَّق شيء بعد.',
      ));
      setPreview(null);
      setPreviewKey((k) => k + 1);
    } else {
      setError(menyoErrorMessage(res.payload, text('The sync was refused. Nothing changed.', 'تم رفض المزامنة. لم يتغير شيء.')));
    }
  };

  const diff = preview?.diff;
  const changes = diff ? changeCount(diff) : 0;

  return (
    <Dialog title={text('Review menu changes from Menyo', 'مراجعة تغييرات القائمة من منيو')} onClose={onClose} wide>
      <div className="max-h-[65vh] space-y-3 overflow-auto px-5 py-4">
        {!preview && !error && (
          <div className="space-y-2" aria-live="polite">
            {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-xl bg-bg" />)}
            <span className="sr-only">{text('Reading your Menyo menu', 'جارٍ قراءة قائمتك على منيو')}</span>
          </div>
        )}
        {notice && <p role="status" className="rounded-lg border-l-2 border-amber bg-amber-50 px-3 py-2 text-xs text-amber">{notice}</p>}
        {error && <p role="alert" className="rounded-lg border-l-2 border-red bg-redsoft px-3 py-2 text-xs text-red">{error}</p>}
        {preview && diff && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-bold text-ink">
                {changes === 0
                  ? text('Everything is already up to date.', 'كل شيء محدّث بالفعل.')
                  : text(`${changes} change${changes === 1 ? '' : 's'} from ${preview.placeName}`, `${changes} تغيير من ${preview.placeName}`)}
              </p>
              <p className="text-[11px] text-ink3">
                {text(`${diff.total} dishes on Menyo · ${diff.unchanged} unchanged`, `${diff.total} طبق على منيو · ${diff.unchanged} دون تغيير`)}
              </p>
            </div>
            {preview.currency !== 'EGP' && (
              <p className="rounded-lg bg-bg px-3 py-2 text-[11px] text-ink2">
                {text(
                  `Menyo prices are in ${preview.currency}. Converted at ${preview.rate.toFixed(2)} EGP per ${preview.currency} (SharmEats rate) and rounded to whole pounds.`,
                  `أسعار منيو بعملة ${preview.currency}. تم التحويل بسعر ${preview.rate.toFixed(2)} جنيه لكل ${preview.currency} وتقريبها لأقرب جنيه.`,
                )}
              </p>
            )}
            <DiffGroup title={text('New sections', 'أقسام جديدة')} count={diff.newSections.length} tone="green">
              {diff.newSections.map((s) => <li key={s}>{s}</li>)}
            </DiffGroup>
            <DiffGroup title={text('New dishes', 'أطباق جديدة')} count={diff.added.length} tone="green">
              {diff.added.map((a) => (
                <li key={a.key} className="flex justify-between gap-3">
                  <span>{a.name} <span className="text-ink3">· {a.section}</span></span>
                  <span className="tabular-nums">{a.priceEgp} EGP</span>
                </li>
              ))}
            </DiffGroup>
            <DiffGroup title={text('Price changes', 'تغييرات الأسعار')} count={diff.priceChanged.length} tone="amber">
              {diff.priceChanged.map((p) => (
                <li key={p.key} className="flex justify-between gap-3">
                  <span>{p.name} <span className="text-ink3">· {p.section}</span></span>
                  <span className="tabular-nums" dir="ltr">
                    <span className="text-ink3 line-through">{p.from}</span> → <span className={p.to > p.from ? 'font-bold text-red' : 'font-bold text-green'}>{p.to} EGP</span>
                  </span>
                </li>
              ))}
            </DiffGroup>
            <DiffGroup title={text('Linked to dishes you already have', 'سيتم ربطها بأطباق موجودة')} count={diff.linked.length} tone="ink">
              {diff.linked.map((l) => <li key={l.key}>{l.name} <span className="text-ink3">· {l.section}</span></li>)}
            </DiffGroup>
            <DiffGroup title={text('Renamed', 'تمت إعادة تسميتها')} count={diff.renamed.length} tone="ink">
              {diff.renamed.map((r) => <li key={r.key}>{r.from} → {r.to} <span className="text-ink3">· {r.section}</span></li>)}
            </DiffGroup>
            <DiffGroup title={text('Availability', 'التوفر')} count={diff.availability.length} tone="amber">
              {diff.availability.map((a) => (
                <li key={a.key}>{a.name} <span className="text-ink3">· {a.section}</span> · {a.available ? text('back on', 'متاح الآن') : text('sold out', 'نفد')}</li>
              ))}
            </DiffGroup>
            <DiffGroup title={text('No longer on Menyo (hidden, not deleted)', 'لم تعد على منيو (ستُخفى ولا تُحذف)')} count={diff.retired.length} tone="red">
              {diff.retired.map((r) => <li key={r.key}>{r.name}</li>)}
            </DiffGroup>
            {preview.warnings.length > 0 && (
              <DiffGroup title={text('Notes', 'ملاحظات')} count={preview.warnings.length} tone="amber">
                {preview.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
              </DiffGroup>
            )}
          </>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
        <p className="text-[11px] text-ink3">
          {canApply
            ? text('Applied in one step: all of it or none of it.', 'يُطبَّق دفعة واحدة: كله أو لا شيء.')
            : text('An owner or manager can apply these changes.', 'يمكن للمالك أو المدير تطبيق هذه التغييرات.')}
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold text-ink3 hover:bg-bg">
            {text('Close', 'إغلاق')}
          </button>
          {canApply && (
            <button
              type="button"
              onClick={() => void apply()}
              disabled={!preview || changes === 0 || applying}
              className="rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white transition hover:bg-accentdark active:scale-[0.98] disabled:opacity-50"
            >
              {applying ? text('Applying…', 'جارٍ التطبيق…') : text(`Apply ${changes} change${changes === 1 ? '' : 's'}`, `تطبيق ${changes} تغيير`)}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// ───────────────────────────── Disconnect ─────────────────────────────

function DisconnectDialog({ placeName, onClose, onConfirm }: { placeName: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const { text } = useMerchantLanguage();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={text('Disconnect Menyo?', 'إلغاء الربط مع منيو؟')} onClose={onClose}>
      <div className="space-y-3 px-5 py-4 text-xs leading-relaxed text-ink2">
        <p>
          {text(
            `SharmEats orders stop appearing on ${placeName}'s Menyo screens and menu syncing stops. Dishes already imported stay on your SharmEats menu; you can edit them here from now on.`,
            `ستتوقف طلبات شارم إيتس عن الظهور على شاشات ${placeName} في منيو وتتوقف مزامنة القائمة. تبقى الأطباق المستوردة في قائمتك ويمكنك تعديلها هنا.`,
          )}
        </p>
        <p>{text('To reconnect you will need a new code from Menyo.', 'لإعادة الربط ستحتاج إلى رمز جديد من منيو.')}</p>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
        <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold text-ink3 hover:bg-bg">
          {text('Keep connected', 'إبقاء الربط')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
            setBusy(false);
          }}
          className="rounded-lg bg-red px-4 py-2 text-xs font-bold text-white transition hover:bg-red-700 active:scale-[0.98] disabled:opacity-50"
        >
          {busy ? text('Disconnecting…', 'جارٍ الإلغاء…') : text('Disconnect', 'إلغاء الربط')}
        </button>
      </div>
    </Dialog>
  );
}
