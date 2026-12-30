'use client';

/**
 * The three business papers. While the setting of migration 329 is off they are
 * extra: an owner can add them before or after opening, and nothing waits for
 * them. `PaperRows` is the list; `PapersCard` is the later place to add them.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { safeDisplayError } from '@/lib/displayError';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  type KycDocument, RESTAURANT_DOC_TYPES, UnusablePhotoError, listMyKycDocuments, refusalReason, uploadKycDocument,
} from '@/lib/kyc';
import { useMerchantLanguage } from '../MerchantLanguage';

/** Latest document per type wins (re-uploads supersede). */
export function latestPapers(docs: readonly KycDocument[]): Map<string, KycDocument> {
  const latest = new Map<string, KycDocument>();
  for (const doc of docs) {
    const seen = latest.get(doc.doc_type);
    if (!seen || doc.created_at > seen.created_at) latest.set(doc.doc_type, doc);
  }
  return latest;
}

export function usePaperUpload(restaurantId: string, done: () => Promise<void>, setError: (error: string | null) => void) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [uploading, setUploading] = useState<string | null>(null);
  const pick = async (docType: string, file: File | undefined) => {
    if (!file) return;
    setUploading(docType);
    setError(null);
    try {
      await uploadKycDocument(supabase, restaurantId, docType, file);
      await done();
    } catch (e: unknown) {
      setError(e instanceof UnusablePhotoError
        ? text('That file cannot be used. Take a photo of the document, or choose a JPG or PNG picture.', 'لا يمكن استخدام هذا الملف. صوّر المستند أو اختر صورة JPG أو PNG.')
        : safeDisplayError(e, { fallback: text('The photo did not upload. Check your connection and try again.', 'لم تُرفع الصورة. راجع الاتصال وحاول مرة أخرى.') }));
    } finally {
      setUploading(null);
    }
  };
  return { uploading, pick };
}

export function PaperRows({ docs, uploading, onPick }: {
  docs: readonly KycDocument[]; uploading: string | null; onPick: (docType: string, file: File | undefined) => void;
}) {
  const { text, language } = useMerchantLanguage();
  const latest = latestPapers(docs);
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {RESTAURANT_DOC_TYPES.map((t) => {
        const doc = latest.get(t.key);
        return (
          <li key={t.key} className="flex items-center justify-between gap-2">
            <span>
              {text(t.label, t.hint)}
              {doc?.status === 'approved' && text(' · approved', ' · مقبول')}
              {doc?.status === 'pending' && text(' · under review', ' · قيد المراجعة')}
              {doc?.status === 'rejected' && (
                <span className="text-red"> · {refusalReason(doc.review_note, language === 'ar') ?? text('rejected — re-upload', 'مرفوض، أعد الرفع')}</span>
              )}
            </span>
            {doc?.status !== 'approved' && (
              <label className="shrink-0 cursor-pointer rounded-lg border border-line px-3 py-2 font-bold focus-within:outline focus-within:outline-2 focus-within:outline-sea">
                {uploading === t.key ? text('Uploading…', 'جارٍ الرفع…') : doc ? text('Re-upload', 'أعد الرفع') : text('Upload', 'رفع')}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
                  disabled={uploading !== null}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = ''; // Allow retrying the same photo after a failed upload.
                    onPick(t.key, file);
                  }} />
              </label>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** For a restaurant that already joined: add the papers whenever they are ready. */
export function PapersCard({ restaurantId }: { restaurantId: string }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [docs, setDocs] = useState<KycDocument[] | null>(null);
  const [needed, setNeeded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, steps] = await Promise.all([
        listMyKycDocuments(supabase, restaurantId),
        supabase.rpc('partner_onboarding_checklist', { p_restaurant_id: restaurantId }),
      ]);
      setNeeded((steps.data as { docs_required?: boolean } | null)?.docs_required === true);
      setDocs(list);
      setFailed(false);
    } catch { setFailed(true); }
  }, [supabase, restaurantId]);
  useEffect(() => { void load(); }, [load]);
  const { uploading, pick } = usePaperUpload(restaurantId, load, setError);

  if (docs === null && !failed) return <div className="h-24 animate-pulse rounded-2xl border border-line bg-white" />;
  if (docs === null) {
    return <div role="status">{text('Your business papers could not be loaded.', 'تعذّر تحميل مستندات المطعم.')}{' '}
      <button type="button" className="underline" onClick={() => void load()}>{text('Try again', 'حاول مرة أخرى')}</button></div>;
  }
  const latest = latestPapers(docs);
  const approved = RESTAURANT_DOC_TYPES.filter((t) => latest.get(t.key)?.status === 'approved').length;
  return (
    <div role="group" aria-label={text('Business papers', 'مستندات المطعم')} className="rounded-2xl border border-line text-sm">
      <h2>{text(`Business papers (${approved}/3 approved)`, `مستندات المطعم (تمت الموافقة على ${approved} من ٣)`)}</h2>
      {approved < RESTAURANT_DOC_TYPES.length && <p className="mt-1 text-ink2">{needed
        ? text('We need all three to let you open. A clear phone photo of each one is enough.', 'نحتاج المستندات الثلاثة حتى تتمكن من الفتح. تكفي صورة واضحة بالهاتف لكل مستند.')
        : text('Add a clear phone photo of each one when you have it. You can take orders in the meantime.', 'أضف صورة واضحة بالهاتف لكل مستند عندما يتوفر لديك. يمكنك استقبال الطلبات في هذه الأثناء.')}</p>}
      <PaperRows docs={docs} uploading={uploading} onPick={(type, file) => void pick(type, file)} />
      {error && <p role="alert" className="mt-2 rounded-lg bg-redsoft px-3 py-2 text-red">{error}</p>}
    </div>
  );
}
