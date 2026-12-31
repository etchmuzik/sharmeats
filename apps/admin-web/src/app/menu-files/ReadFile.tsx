'use client';

import { useEffect, useRef, useState } from 'react';
import { MENU_BUCKET } from '@sharmeats/menu-upload';
import { DOWNLOAD_MB, type FoundDish, MenuReadError, type Progress, readMenuFile } from '@sharmeats/menu-read';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type AdminMenuFile, readingLines } from '@/lib/menuDraft';

/**
 * Reads the file on screen, in this browser, and hands the lines to the draft.
 * A price it is not sure of is left out of the line and shown here instead.
 */
export function ReadFile({ file, onLines }: { file: AdminMenuFile; onLines: (lines: string) => void }) {
  const [on, setOn] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unsure, setUnsure] = useState<FoundDish[]>([]);
  const alive = useRef(true);
  // The team may type or correct prices while this file is being read.
  const append = useRef(onLines);
  useEffect(() => { append.current = onLines; }, [onLines]);

  useEffect(() => {
    alive.current = true;
    void createSupabaseBrowserClient().from('platform_settings').select('value').eq('key', 'menu_reading').maybeSingle()
      .then(({ data }) => { if (alive.current) setOn((data as { value: unknown } | null)?.value === true); }, () => undefined);
    return () => { alive.current = false; };
  }, []);
  if (!on) return null;

  async function read() {
    setMessage(null);
    setUnsure([]);
    setProgress({ stage: 'loading', part: 0, page: 1, pages: 1 });
    try {
      const { data, error } = await createSupabaseBrowserClient().storage.from(MENU_BUCKET).download(file.storage_path);
      if (error || !data) throw new MenuReadError('download');
      const { sections, pagesLeftOut, pagesUnclear } = await readMenuFile(data, file.kind, now => { if (alive.current) setProgress(now); });
      if (!alive.current) return;
      const { lines, unsure: left } = readingLines(sections);
      setUnsure(left);
      setMessage(pagesUnclear ? 'The writing is too decorative or blurred to read safely. Type those dishes from the file.' : !lines ? 'No prices found. Type the dishes from the file.' : pagesLeftOut ? `The last ${pagesLeftOut} pages were not read.` : null);
      if (lines) append.current(lines);
    } catch (problem) {
      if (alive.current) setMessage(problem instanceof MenuReadError && problem.problem === 'download' ? 'The connection dropped. Try again.' : 'This file could not be read here. Type the dishes from the file.');
    } finally {
      if (alive.current) setProgress(null);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button type="button" disabled={progress !== null} onClick={() => void read()} className="min-h-11 rounded-lg border border-line px-3 font-semibold disabled:opacity-50">
        {progress ? (progress.stage === 'loading' ? 'Getting ready…' : `Reading page ${progress.page} of ${progress.pages}, ${Math.round(progress.part * 100)}%`) : 'Read this file'}
      </button>
      <p className="text-ink3">Reads the dishes into the box below. Downloads about {DOWNLOAD_MB} MB the first time.</p>
      {message && <p role="status" className="text-amber-800">{message}</p>}
      {unsure.length > 0 && (
        <div className="rounded-xl bg-amber-50 p-3 text-amber-800">
          <p className="font-semibold">Not sure about these. Check the name and type the price in the box:</p>
          <ul className="mt-2 flex flex-col gap-2">
            {unsure.map((dish, i) => (
              <li key={i}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a strip cut from the file, only in memory */}
                {dish.picture && <img src={dish.picture} alt="" className="max-h-16 rounded border border-line" />}
                <bdi>{dish.name}</bdi>: {dish.prices.map(price => `${price.label ? `${price.label} ` : ''}${price.value ?? 'no price'}`).join(', ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
