'use client';

import { safeDisplayError } from '@/lib/displayError';

import { useEffect, useRef, useState } from 'react';
import {
  MENU_CSV_TEMPLATE,
  parseMenuCsv,
  type ExistingMenuEntry,
  type MenuCsvResult,
} from '@/lib/menuCsv';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { permissionDeniedCopy } from '@/lib/capabilities';
import { useMerchantLanguage } from '../MerchantLanguage';
import { useToast } from '../Toast';

const TEMPLATE_URL = `data:text/csv;charset=utf-8,${encodeURIComponent(MENU_CSV_TEMPLATE)}`;

// import_merchant_menu raises `CSV_IMPORT_INVALID: <reason>` with a
// pre-written, staff-safe reason (never SQL detail or customer data) — unlike
// other backend errors, that text is meant to be shown verbatim.
const CSV_IMPORT_INVALID_PREFIX = 'CSV_IMPORT_INVALID:';

function csvImportInvalidDetail(error: unknown): string | null {
  const message =
    error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : null;
  if (!message?.startsWith(CSV_IMPORT_INVALID_PREFIX)) return null;
  return message.slice(0, 512);
}

export function MenuCsvImporter({
  restaurantId,
  existingItems,
  onImported,
}: {
  restaurantId: string;
  existingItems: ExistingMenuEntry[];
  onImported: () => boolean | void | Promise<boolean | void>;
}) {
  const { text } = useMerchantLanguage();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [fileContents, setFileContents] = useState('');
  const [result, setResult] = useState<MenuCsvResult | null>(null);
  const [reading, setReading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [serverError, setServerError] = useState('');

  const clear = () => {
    setFileName('');
    setFileContents('');
    setResult(null);
    setServerError('');
    if (inputRef.current) inputRef.current.value = '';
  };

  const chooseFile = async (file: File | undefined) => {
    clear();
    if (!file) return;
    setFileName(file.name);
    setReading(true);

    try {
      if (file.size > 2 * 1024 * 1024) {
        setResult({
          rows: [],
          sectionCount: 0,
          errors: [
            {
              row: 1,
              column: 'file',
              message: text('CSV files must be 2 MB or smaller.', 'الحد الأقصى لحجم الملف 2 ميجابايت.'),
            },
          ],
        });
        return;
      }

      const contents = await file.text();
      setFileContents(contents);
      setResult(parseMenuCsv(contents, existingItems));
    } catch {
      setResult({
        rows: [],
        sectionCount: 0,
        errors: [
          {
            row: 1,
            column: 'file',
            message: 'This file could not be read. Download a fresh template and try again.',
          },
        ],
      });
    } finally {
      setReading(false);
    }
  };

  // A failed RPC response can mean either a database rejection or a lost
  // response after commit. MenuManager refreshes in that path; when its item
  // props change, re-run the local collision checks before offering Retry.
  useEffect(() => {
    if (!fileContents || reading || importing) return;
    setResult(parseMenuCsv(fileContents, existingItems));
  }, [existingItems, fileContents, importing, reading]);

  const importRows = async () => {
    if (!result || result.errors.length > 0 || result.rows.length === 0 || importing) return;
    setImporting(true);
    setServerError('');

    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase.rpc('import_merchant_menu', {
      p_restaurant_id: restaurantId,
      p_rows: result.rows,
    });

    if (error) {
      const detail = permissionDeniedCopy(error)
        ?? csvImportInvalidDetail(error)
        ?? safeDisplayError(error, { fallback: 'Could not import the menu. Please try again.' });
      let refreshed = false;
      try {
        refreshed = (await onImported()) !== false;
      } catch {
        refreshed = false;
      }
      setServerError(
        refreshed
          ? `The import outcome could not be confirmed. The menu was refreshed—check it before retrying. ${detail}`
          : `The import outcome could not be confirmed, and the menu could not be refreshed. Refresh the page and check the menu before retrying. ${detail}`,
      );
      setImporting(false);
      return;
    }

    const itemCount = result.rows.length;
    await onImported();
    clear();
    setImporting(false);
    toast(`Imported ${itemCount} menu ${itemCount === 1 ? 'item' : 'items'}`, 'success');
  };

  return (
    <section className="border-t border-line pt-4" aria-labelledby="csv-import-heading">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div>
          <h3 id="csv-import-heading" className="text-sm font-bold text-ink">
            {text('Import menu from CSV', 'استيراد القائمة من ملف CSV')}
          </h3>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink3">
            {text('Add up to 500 items at once. Existing items are never overwritten, and the database rejects the entire import if any row is invalid. Use whole-EGP prices, separate flags with |, and enter true or false for availability.', 'أضف حتى 500 صنف دفعة واحدة. تظل الأصناف الموجودة محفوظة، ويُرفض الاستيراد إذا احتوى أي صف على خطأ. أدخل الأسعار بالجنيه الصحيح وافصل خصائص الصنف بالرمز | واكتب true أو false للتوفر.')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={TEMPLATE_URL}
            download="sharm-eats-menu-template.csv"
            className="rounded-lg border border-line px-3 py-2 text-xs font-semibold text-ink2 transition hover:border-accent hover:text-accent active:scale-[0.98]"
          >
            {text('Download template', 'تنزيل النموذج')}
          </a>
          <label className="cursor-pointer rounded-lg bg-accent px-3 py-2 text-xs font-bold text-white transition active:scale-[0.98]">
            {text('Choose CSV', 'اختر ملف CSV')}
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              aria-label={text('Choose menu CSV', 'اختر ملف القائمة بصيغة CSV')}
              disabled={reading || importing}
              onChange={(event) => void chooseFile(event.target.files?.[0])}
            />
          </label>
        </div>
      </div>

      {reading && (
        <div className="mt-4 animate-pulse border-t border-line pt-4" aria-live="polite">
          <div className="h-4 w-40 rounded bg-line" />
          <div className="mt-3 h-8 w-full rounded bg-bg" />
          <span className="sr-only">{text('Reading CSV', 'جارٍ قراءة الملف')}</span>
        </div>
      )}

      {result && !reading && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-bold text-ink">{fileName}</p>
              {result.errors.length === 0 && (
                <p className="text-xs text-ink3">
                  {result.rows.length} {result.rows.length === 1 ? 'item' : 'items'} across{' '}
                  {result.sectionCount} {result.sectionCount === 1 ? 'section' : 'sections'}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={clear}
              disabled={importing}
              className="rounded-lg px-3 py-1.5 text-xs font-semibold text-ink3 transition hover:bg-bg hover:text-ink active:scale-[0.98] disabled:opacity-50"
            >
              {text('Remove file', 'إزالة الملف')}
            </button>
          </div>

          {serverError && (
            <p
              role="alert"
              className="mt-3 border-l-2 border-red bg-redsoft px-4 py-3 text-sm text-red"
            >
              {serverError}
            </p>
          )}

          {result.errors.length > 0 ? (
            <div role="alert" className="mt-3 border-l-2 border-red bg-redsoft px-4 py-3">
              <p className="text-sm font-bold text-red">
                Fix {result.errors.length} {result.errors.length === 1 ? 'error' : 'errors'} before
                importing
              </p>
              <ul className="mt-2 max-h-52 space-y-1 overflow-y-auto text-xs text-red">
                {result.errors.map((error, index) => (
                  <li key={`${error.row}-${error.column}-${index}`}>
                    Row {error.row}, {error.column}: {error.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <>
              <div className="mt-3 overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead className="bg-bg text-ink3">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{text('Section', 'القسم')}</th>
                      <th className="px-3 py-2 font-semibold">{text('Item', 'الصنف')}</th>
                      <th className="px-3 py-2 text-right font-semibold">{text('Price', 'السعر')}</th>
                      <th className="px-3 py-2 font-semibold">{text('Status', 'الحالة')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {result.rows.slice(0, 50).map((row, index) => (
                      <tr key={`${row.section_name}-${row.item_name}-${index}`}>
                        <td className="px-3 py-2 text-ink2">{row.section_name}</td>
                        <td className="px-3 py-2 font-semibold text-ink">{row.item_name}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-ink">
                          {row.price_egp} EGP
                        </td>
                        <td className="px-3 py-2 text-ink2">
                          {row.is_available ? text('In stock','متوفر') : text('Out of stock','نفد')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {result.rows.length > 50 && (
                <p className="mt-2 text-xs text-ink3">
                  Previewing 50 of {result.rows.length} items.
                </p>
              )}

              <div className="mt-4 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                <p className="max-w-lg text-xs leading-relaxed text-ink3">
                  {text('Import adds new items and reuses matching section names. A matching item name in the same section stops the whole import.', 'تُضاف الأصناف الجديدة إلى الأقسام المطابقة. يتوقف الاستيراد إذا تكرر اسم صنف داخل القسم نفسه.')}
                </p>
                <button
                  type="button"
                  onClick={importRows}
                  disabled={importing}
                  className="w-full rounded-lg bg-accent px-5 py-2 text-sm font-bold text-white transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  {importing
                    ? 'Importing safely…'
                    : `Import ${result.rows.length} ${result.rows.length === 1 ? 'item' : 'items'}`}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
