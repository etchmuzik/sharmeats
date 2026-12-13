'use client';

import { safeDisplayError } from '@/lib/displayError';

/**
 * The merchant's home while their application is under review (submitted) or
 * after a rejection. Checklist: submitted ✓ → 3 KYC docs → menu (ops-seeded) →
 * go-live. Doc statuses refetch on upload and every 30s (cheap poll — the page
 * is only ever open pre-launch, realtime channel not worth it here).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { StaffOnboardingRow } from '@/lib/onboarding';
import {
  type KycDocument, RESTAURANT_DOC_TYPES, listMyKycDocuments, uploadKycDocument,
} from '@/lib/kyc';
import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantApplication } from '../MerchantShell';

export function ApplicationStatus({
  staff, phase,
}: { staff: StaffOnboardingRow; phase: 'submitted' | 'rejected' }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [docs, setDocs] = useState<KycDocument[] | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setDocs(await listMyKycDocuments(supabase, staff.restaurant_id));
      // Auto-advance: when admin approves (or the status otherwise leaves
      // submitted/rejected), reload so the root page re-routes to the dashboard.
      const { data } = await supabase
        .from('restaurants')
        .select('onboarding_status')
        .eq('id', staff.restaurant_id)
        .single();
      const s = (data as { onboarding_status: string } | null)?.onboarding_status;
      if (s && s !== 'submitted' && s !== 'rejected') window.location.reload();
    } catch {
      setError(text('Could not load your documents — pull to refresh or try again shortly.', 'تعذّر تحميل المستندات. حدّث الصفحة أو حاول لاحقًا.'));
    }
  }, [supabase, staff.restaurant_id, text]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  // Latest doc per type wins (re-uploads supersede).
  const latestByType = new Map<string, KycDocument>();
  for (const d of docs ?? []) {
    const prev = latestByType.get(d.doc_type);
    if (!prev || d.created_at > prev.created_at) latestByType.set(d.doc_type, d);
  }
  const approvedCount = RESTAURANT_DOC_TYPES
    .filter((t) => latestByType.get(t.key)?.status === 'approved').length;

  async function onPick(docType: string, file: File | undefined) {
    if (!file) return;
    setUploading(docType);
    setError(null);
    try {
      await uploadKycDocument(supabase, staff.restaurant_id, docType, file);
      await refresh();
    } catch (e: unknown) {
      setError(safeDisplayError(e, { fallback: text('Upload failed — try again.', 'تعذّر الرفع. حاول مرة أخرى.') }));
    } finally {
      setUploading(null);
    }
  }

  return (
    <MerchantApplication signOut>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-extrabold">{staff.restaurants.name}</h1>
      </div>

      {phase === 'rejected' && (
        <div className="rounded-xl border border-red bg-redsoft p-4 text-sm">
          <p className="font-bold text-red">{text('Your application was not approved.', 'لم تتم الموافقة على طلبك.')}</p>
          <p className="mt-1">{staff.restaurants.onboarding_rejection_reason ?? text('Contact support for details.', 'تواصل مع الدعم للتفاصيل.')}</p>
          <p className="mt-2 text-ink2">{text('Fix the documents below and our team will take another look, or email partners@sharmeats.online.', 'حدّث المستندات أدناه ليعيد الفريق مراجعتها أو راسل partners@sharmeats.online.')}</p>
        </div>
      )}

      <ol className="flex flex-col gap-3">
        <li className="rounded-xl border border-line p-4 text-sm">
          <span className="font-bold">{text('Application submitted.', 'تم تقديم الطلب.')}</span>
        </li>

        <li className="rounded-xl border border-line p-4 text-sm">
          <p className="font-bold">
            {text(`Business documents (${approvedCount}/3 approved)`, `مستندات المطعم (تمت الموافقة على ${approvedCount} من ٣)`)}
          </p>
          {docs === null ? (
            <p className="mt-2 text-ink2">{text('Loading…', 'جارٍ التحميل…')}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {RESTAURANT_DOC_TYPES.map((t) => {
                const doc = latestByType.get(t.key);
                return (
                  <li key={t.key} className="flex items-center justify-between gap-2">
                    <span>
                      {text(t.label, t.hint)}
                      {doc?.status === 'approved' && text(' · approved', ' · مقبول')}
                      {doc?.status === 'pending' && text(' · under review', ' · قيد المراجعة')}
                      {doc?.status === 'rejected' && (
                        <span className="text-red"> · {doc.review_note ?? text('rejected — re-upload', 'مرفوض، أعد الرفع')}</span>
                      )}
                    </span>
                    {doc?.status !== 'approved' && (
                      <label className="shrink-0 cursor-pointer rounded-lg border border-line px-3 py-2 font-bold focus-within:outline focus-within:outline-2 focus-within:outline-sea">
                        {uploading === t.key ? text('Uploading…', 'جارٍ الرفع…') : doc ? text('Re-upload', 'أعد الرفع') : text('Upload', 'رفع')}
                        <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
                          disabled={uploading !== null}
                          onChange={(e) => onPick(t.key, e.target.files?.[0])} />
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </li>

        <li className="rounded-xl border border-line p-4 text-sm">
          {text('After review, our team helps build your menu. Prepare a list of dishes and prices in EGP.', 'بعد المراجعة يساعدك فريقنا في تجهيز قائمة الطعام. جهّز الأصناف بالأسعار بالجنيه المصري.')}
        </li>

        <li className="rounded-xl border border-line p-4 text-sm">
          {text('After approval the restaurant appears closed. Set your hours, then choose Open for orders when ready.', 'بعد الموافقة يظهر مطعمك مغلقًا. اضبط المواعيد ثم اختر «افتح لاستقبال الطلبات» عندما تكون جاهزًا.')}
        </li>
      </ol>

      {error && <p className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
    </MerchantApplication>
  );
}
