'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { AdminMenuFile } from '@/lib/menuDraft';

/** On an application: how many menu files came with it, and whether the dishes were made yet. */
export function MenuFilesLink({ restaurantId }: { restaurantId: string }) {
  const [files, setFiles] = useState<AdminMenuFile[] | 'failed' | null>(null);
  useEffect(() => {
    let cancelled = false;
    void createSupabaseBrowserClient().rpc('admin_menu_files', { p_restaurant_id: restaurantId }).then(({ data, error }) => {
      if (!cancelled) setFiles(error || !Array.isArray(data) ? 'failed' : (data as AdminMenuFile[]));
    });
    return () => { cancelled = true; };
  }, [restaurantId]);

  if (files === null) return null;
  if (files === 'failed') return <p className="mt-2 text-ink3">Menu files: could not check.</p>;
  if (!files.length) return <p className="mt-2 text-ink3">Menu files: none sent.</p>;
  const waiting = files.filter(file => !file.used_at).length;
  return (
    <p className={`mt-2 ${waiting ? 'text-amber-800' : 'text-green-700'}`}>
      <Link className="font-semibold underline" href={`/menu-files?restaurant=${restaurantId}`}>Menu files: {files.length}</Link>
      {waiting === 0 ? ' · dishes made' : waiting === files.length ? ' · dishes not made yet' : ` · ${waiting} still to turn into dishes`}
    </p>
  );
}
