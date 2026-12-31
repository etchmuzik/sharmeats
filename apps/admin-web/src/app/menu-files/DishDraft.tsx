'use client';

import { useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type AdminMenuFile, type DishRow, dishRows } from '@/lib/menuDraft';
import { parseQuickMenu } from '@/lib/quickMenu';
import { ReadFile } from './ReadFile';

const draftKey = (restaurantId: string) => `sharmeats.menu-draft.${restaurantId}`;

function saveFailure(error: { message?: string } | null): string {
  const text = error?.message ?? '';
  // import_merchant_menu writes this text for people; anything else stays hidden.
  if (text.startsWith('CSV_IMPORT_INVALID:')) return `Nothing was saved. ${text.slice('CSV_IMPORT_INVALID:'.length).trim().slice(0, 300)}`;
  return 'Could not confirm the dishes were saved. Open the menu to check before trying again.';
}

/**
 * The dishes of one menu as a draft on this page. Nothing reaches the restaurant's
 * menu until a person has compared the prices with the file and pressed save.
 */
export function DishDraft({ restaurantId, file, visible, fileCount, onSaved }: {
  restaurantId: string;
  /** The file on screen. */
  file: AdminMenuFile;
  visible: boolean;
  fileCount: number;
  /** `all` when the dishes cover every file, not only the one on screen. */
  onSaved: (count: number, all: boolean) => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [checked, setChecked] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { try { setDraft(localStorage.getItem(draftKey(restaurantId)) ?? ''); } catch { /* This visit only. */ } }, [restaurantId]);

  const menu = useMemo(() => parseQuickMenu(draft), [draft]);
  const { rows, problems } = useMemo(() => dishRows(menu), [menu]);

  function change(value: string) {
    setDraft(value);
    setChecked(false); // A changed price has to be compared again.
    setError(null);
    try { if (value) localStorage.setItem(draftKey(restaurantId), value); else localStorage.removeItem(draftKey(restaurantId)); } catch { /* This visit only. */ }
  }

  async function save() {
    setBusy(true);
    setError(null);
    const { error: failed } = await createSupabaseBrowserClient().rpc('import_merchant_menu', { p_restaurant_id: restaurantId, p_rows: rows satisfies DishRow[] });
    if (failed) setError(saveFailure(failed));
    else {
      change('');
      await onSaved(rows.length, all || fileCount === 1);
    }
    setBusy(false);
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4 text-sm">
      <h2 className="text-base font-bold">Dishes from this menu</h2>
      {!busy && <ReadFile key={file.id} file={file} onLines={lines => change([draft.trim(), lines].filter(Boolean).join('\n'))} />}
      <label htmlFor="dish-draft" className="text-ink2">One dish per line with its price in EGP. A line ending in “:” starts a section. Arabic is fine. This is a draft: it is saved only on this device until you add it.</label>
      <textarea id="dish-draft" dir="auto" className="min-h-48 w-full rounded-xl border border-line px-4 py-3 font-mono text-base outline-none focus:border-accent"
        value={draft} disabled={busy} onChange={event => change(event.target.value)} placeholder={'Grills:\nKofta 120\nطعمية ٢٠\nDrinks:\nTea 10'} />

      {menu.skipped.length > 0 && (
        <div className="rounded-xl bg-amber-50 p-3 text-amber-800">
          <p className="font-semibold">Left out, because no whole price was found:</p>
          <ul>{menu.skipped.map(line => <li key={line.line}>Line {line.line}: <bdi>{line.text}</bdi></li>)}</ul>
        </div>
      )}
      {problems.map(problem => <p key={problem} role="alert" className="text-red">{problem}</p>)}

      {rows.length > 0 && (
        <>
          <h3 className="font-bold">Compare each price with the menu</h3>
          <table className="w-full"><tbody>
            {menu.sections.map(section => [
              <tr key={section.name}><th colSpan={2} className="border-b border-line pt-3 text-start" dir="auto">{section.name}</th></tr>,
              ...section.dishes.map((dish, i) => (
                <tr key={`${section.name}-${i}`} className="border-b border-line">
                  <td className="py-1.5" dir="auto">{dish.name}</td>
                  <td className="py-1.5 text-end text-base font-bold tabular-nums">{dish.price} EGP</td>
                </tr>
              )),
            ])}
          </tbody></table>
          {fileCount > 1 && (
            <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={all} onChange={event => setAll(event.target.checked)} />
              These dishes cover all {fileCount} files, not only the one on screen</label>
          )}
          <label className="flex items-start gap-2 font-semibold"><input type="checkbox" className="mt-1" checked={checked} onChange={event => setChecked(event.target.checked)} />
            I compared every price with the menu</label>
          <p className="text-ink2">{visible ? 'This restaurant is already visible, so customers see these dishes as soon as you add them.' : 'Customers see these dishes only after the restaurant is approved.'}</p>
          {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-red">{error}</p>}
          <button type="button" disabled={busy || !checked || problems.length > 0} onClick={() => void save()}
            className="rounded-xl bg-accent px-4 py-3 font-bold text-white disabled:opacity-40">{busy ? 'Adding…' : `Add ${rows.length} ${rows.length === 1 ? 'dish' : 'dishes'}`}</button>
        </>
      )}
    </section>
  );
}
