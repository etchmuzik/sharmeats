'use client';

import { useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { areaList, PAPER_LABEL, SERVICE_LABEL, type ServiceReadiness } from '@/lib/onboardingQueue';
import { useToast } from '../Toast';

/**
 * What a grocery or pharmacy still waits for before any shop can be approved:
 * which papers it must show, and Food's delivery fee in every area. Nothing is
 * ticked in advance but the pharmacy licence, which a pharmacy always shows.
 */
export function ServicePapers({ readiness, onSaved }: { readiness: ServiceReadiness; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const { service, required_docs: decided, fee_gaps: gaps } = readiness;
  const label = SERVICE_LABEL[service];
  const always = service === 'pharmacy' ? 'pharmacy_license' : null;
  const [picked, setPicked] = useState<string[]>(decided ?? (always ? [always] : []));
  const [saving, setSaving] = useState(false);

  async function save(docs: string[]) {
    const papers = docs.map((doc) => PAPER_LABEL[doc]).join(', ');
    if (!window.confirm(docs.length
      ? `Every ${service} must show these before it opens: ${papers}?\n\nOne that is open now needs them the next time it opens.`
      : `Let every ${service} open without showing any papers first?\n\nYou still approve each shop yourself.`)) return;
    setSaving(true);
    const { error } = await createSupabaseBrowserClient().rpc('admin_decide_service_papers', { p_vertical_id: service, p_required_docs: docs });
    if (error) toast(safeDisplayError(error, { fallback: 'Could not save this. Please try again.', known: {
      MFA_REQUIRED: 'Sign in again with your authenticator code to change this.',
      OWNER_REQUIRED: 'Only the platform owner’s login can decide a pharmacy’s papers.',
    } }), 'error');
    else toast(`${label} papers saved.`, 'success');
    await onSaved();
    setSaving(false);
  }

  return (
    <section aria-label={`${label} rules`} className="space-y-3 rounded-2xl border border-line bg-white p-4 text-sm">
      <p>
        <strong>{label}: {decided === null ? 'papers not decided yet.' : decided.length ? `papers first: ${decided.map((doc) => PAPER_LABEL[doc]).join(', ')}.` : 'no papers first.'}</strong>{' '}
        {decided === null && <span className="text-ink2">No {service} can be approved until you choose.</span>}
      </p>
      <p className={gaps.length ? 'text-amber-800' : 'text-ink2'}>{gaps.length
        ? `Delivery fee missing or not the same as Food’s in ${areaList(gaps)}. No ${service} can be approved, and none can take an order there, until it matches.`
        : 'Every area has the same delivery fee as Food. If you change Food’s, change this one too.'}</p>
      {always && <p className="text-ink2">A pharmacy always shows its pharmacy licence. Only the platform owner’s login can choose the other papers and sign off a licence.</p>}
      <fieldset disabled={saving} className="flex flex-wrap items-center gap-3">
        <legend className="sr-only">Papers a {service} must show before it opens</legend>
        {Object.entries(PAPER_LABEL).map(([key, name]) => (
          <label key={key} className="flex min-h-[44px] items-center gap-2">
            <input type="checkbox" checked={picked.includes(key)} disabled={key === always}
              onChange={(e) => setPicked((now) => e.target.checked ? [...now, key] : now.filter((doc) => doc !== key))} />{name}
          </label>
        ))}
        <button type="button" disabled={picked.length === 0} onClick={() => void save(picked)}
          className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent disabled:opacity-40">Ask for these first</button>
        {service !== 'pharmacy' && <button type="button" onClick={() => void save([])}
          className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent disabled:opacity-40">No papers first</button>}
      </fieldset>
      <details>
        <summary className="cursor-pointer font-semibold">When this service goes public</summary>
        <p className="mt-2 text-ink2">Shops approved in early access are hidden at that moment. Their products and reviews are kept. For each one:</p>
        <ol className="mt-1 list-decimal space-y-1 ps-5 text-ink2">
          <li>Check it in the list below, then choose Approve and publish closed again.</li>
          <li>Ask the owner to sign in and choose Open for orders. Only the owner can open it.</li>
          <li>Look at the shop as a customer before you tell anyone.</li>
        </ol>
      </details>
    </section>
  );
}
