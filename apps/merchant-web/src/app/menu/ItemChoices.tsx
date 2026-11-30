'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from '../MerchantLanguage';

interface Choice {
  id: string;
  name: string;
  price_delta_egp: number;
  is_default: boolean;
  is_available: boolean;
  restock_at: string | null;
  max_quantity: number;
  sort_order: number;
}

interface ChoiceGroup {
  id: string;
  name: string;
  style: string | null;
  required: boolean;
  min_select: number;
  max_select: number;
  sort_order: number;
  modifier_options: Choice[];
}

const button = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
const input = 'mt-1 block w-full rounded-lg border border-line px-3 py-2';
const styles = [
  ['list', 'List', 'قائمة'], ['size', 'Size', 'الحجم'], ['addons', 'Extras', 'إضافات'],
  ['ingredients', 'Included ingredients', 'مكونات قابلة للإزالة'], ['builder', 'Build your own', 'حسب الاختيار'],
] as const;

function newOption(sort_order: number): Choice {
  return { id: crypto.randomUUID(), name: '', price_delta_egp: 0, is_default: false, is_available: true, restock_at: null, max_quantity: 1, sort_order };
}

function GroupForm({ initial, itemId, onSaved, onCancel }: {
  initial: ChoiceGroup; itemId: string; onSaved: () => void; onCancel: () => void;
}) {
  const { text } = useMerchantLanguage();
  const [group, setGroup] = useState(initial);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const options = group.modifier_options;

  function patchOption(id: string, patch: Partial<Choice>) {
    setGroup(current => ({ ...current, modifier_options: current.modifier_options.map(o => o.id === id ? { ...o, ...patch } : o) }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    const min = Math.max(group.min_select, group.required ? 1 : 0);
    if (!group.name.trim() || !options.length || options.some(o => !o.name.trim()) ||
        !Number.isInteger(group.min_select) || !Number.isInteger(group.max_select) ||
        min > group.max_select || group.max_select > options.length || options.length > 100 || options.filter(o => o.is_default).length > group.max_select) {
      setError(text('Check the group name, choices, defaults and selection limits.', 'راجع اسم المجموعة والاختيارات والقيم الافتراضية وحدود الاختيار.'));
      return;
    }
    lock.current = true;
    setSaving(true);
    setError('');
    try {
      const { error } = await createSupabaseBrowserClient().rpc('merchant_save_modifier_group', {
        p_item_id: itemId, p_group_id: group.id, p_name: group.name.trim(), p_style: group.style || 'list',
        p_required: group.required, p_min_select: group.min_select, p_max_select: group.max_select,
        p_options: options.map(o => ({ id: o.id, name: o.name.trim(), price_delta_egp: o.price_delta_egp, is_default: o.is_default,
          ...(group.style === 'addons' && o.price_delta_egp >= 0 ? { max_quantity: o.max_quantity ?? 1 } : {}),
        })),
      });
      if (error) throw error;
      onSaved();
    } catch {
      setError(text('Could not confirm the changes. Your edits are here. Try saving again.', 'تعذّر تأكيد التغييرات. تعديلاتك محفوظة هنا. حاول الحفظ مرة أخرى.'));
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="space-y-3 rounded-xl border border-line bg-white p-3">
    <fieldset disabled={saving} className="space-y-3">
      <legend className="font-bold">{text('Choice group', 'مجموعة اختيارات')}</legend>
      <label className="block">{text('Group name', 'اسم المجموعة')}<input required className={input} value={group.name} onChange={e => setGroup({ ...group, name: e.target.value })} /></label>
      <label className="block">{text('Presentation', 'طريقة العرض')}<select className={input} value={group.style || 'list'} onChange={e => setGroup({ ...group, style: e.target.value })}>{styles.map(([value, en, ar]) => <option key={value} value={value}>{text(en, ar)}</option>)}</select></label>
      <label className="block"><input type="checkbox" checked={group.required} onChange={e => setGroup({ ...group, required: e.target.checked })} /> {text('Required group', 'مجموعة إلزامية')}</label>
      <div className="flex gap-3">
        <label>{text('Minimum choices', 'أقل عدد اختيارات')}<input type="number" min="0" step="1" required className={input} value={group.min_select} onChange={e => setGroup({ ...group, min_select: Number(e.target.value) })} /></label>
        <label>{text('Maximum choices', 'أقصى عدد اختيارات')}<input type="number" min="1" step="1" required className={input} value={group.max_select} onChange={e => setGroup({ ...group, max_select: Number(e.target.value) })} /></label>
      </div>
      {options.map((option, index) => <fieldset key={option.id} className="space-y-2 border-t border-line pt-2">
        <legend>{text('Choice', 'اختيار')} {index + 1}</legend>
        <label className="block">{text('Choice name', 'اسم الاختيار')}<input required className={input} value={option.name} onChange={e => patchOption(option.id, { name: e.target.value })} /></label>
        <label className="block">{text('Price adjustment (EGP)', 'فرق السعر (ج.م.)')}<input type="number" min="-2000" max="2000" step="1" required className={input} value={option.price_delta_egp} onChange={e => patchOption(option.id, { price_delta_egp: Number(e.target.value) })} /></label>
        {group.style === 'addons' && option.price_delta_egp >= 0 && <label className="block">{text('Maximum servings per item', 'أقصى عدد حصص لكل صنف')}
          <input type="number" min="1" max="99" step="1" required className={input} value={option.max_quantity ?? 1} onChange={e => patchOption(option.id, { max_quantity: Number(e.target.value) })} />
        </label>}
        <label className="me-3"><input type="checkbox" checked={option.is_default} onChange={e => patchOption(option.id, { is_default: e.target.checked })} /> {text('Selected by default', 'محدد افتراضياً')}</label>
        <button className={button} type="button" onClick={() => setGroup({ ...group, modifier_options: options.filter(o => o.id !== option.id) })}>{text('Remove choice', 'حذف الاختيار')}</button>
      </fieldset>)}
      <button className={button} type="button" disabled={options.length >= 100} onClick={() => setGroup({ ...group, modifier_options: [...options, newOption(options.length)] })}>{text('Add choice', 'إضافة اختيار')}</button>
    </fieldset>
    {error && <p role="alert" className="text-red">{error}</p>}
    <div className="flex gap-2"><button className={button} type="button" disabled={saving} onClick={onCancel}>{text('Cancel', 'إلغاء')}</button>
      <button className={button} type="submit" disabled={saving}>{text('Save group', 'حفظ المجموعة')}</button></div>
  </form>;
}

export function ItemChoices({ itemId, itemName, editable }: { itemId: string; itemName: string; editable: boolean }) {
  const { language, direction, text } = useMerchantLanguage();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<ChoiceGroup[]>([]);
  const [busy, setBusy] = useState(false);
  const [timerFor, setTimerFor] = useState<string | null>(null);
  const [minutes, setMinutes] = useState('30');
  const [removing, setRemoving] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChoiceGroup | null>(null);
  const [error, setError] = useState<'load' | 'stock' | 'delete' | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const mounted = useRef(true);
  const stockLock = useRef(false);
  const stockIntent = useRef<{ id: string; available: boolean; timed: boolean } | null>(null);
  const panelId = useId();
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setError(null);
    async function load() {
      try {
        const { data, error } = await createSupabaseBrowserClient().from('modifiers')
          .select('id,name,style,required,min_select,max_select,sort_order,modifier_options(id,name,price_delta_egp,is_default,is_available:option_in_stock,restock_at,max_quantity,sort_order)')
          .eq('item_id', itemId).order('sort_order').order('id');
        if (error) throw error;
        if (!current) return;
        const fresh = (data as ChoiceGroup[]).map(g => ({ ...g, modifier_options: [...g.modifier_options].sort((a,b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)) }));
        setGroups(fresh);
        const intent = stockIntent.current;
        if (intent) {
          const option = fresh.flatMap(group => group.modifier_options).find(option => option.id === intent.id);
          if (!option || option.is_available !== intent.available || (!intent.available && !!option.restock_at !== intent.timed)) setError('stock');
          stockIntent.current = null;
        }
      } catch {
        if (current) setError('load');
      } finally {
        if (current) setLoading(false);
      }
    }
    void load();
    return () => { current = false; };
  }, [itemId, open, revision]);

  useEffect(() => {
    if (!open || editing || busy || loading) return;
    const deadlines = groups.flatMap(g => g.modifier_options)
      .flatMap(o => !o.is_available && o.restock_at ? [Date.parse(o.restock_at)] : []);
    // Read back authoritative stock at expiry or when the tablet regains focus.
    // A device clock ahead of the server rereads after a short delay.
    const delay = error ? 30_000 : Math.max(5_000, Math.min(60_000, Math.min(...deadlines) - Date.now() + 100));
    const checkVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = setInterval(checkVisible, delay);
    window.addEventListener('focus', checkVisible);
    window.addEventListener('online', checkVisible);
    return () => { clearInterval(timer); window.removeEventListener('focus', checkVisible); window.removeEventListener('online', checkVisible); };
  }, [groups, open, editing, busy, loading, error, refresh]);

  async function setStock(option: Choice, available: boolean, duration?: number) {
    if (stockLock.current || stockIntent.current) return;
    stockLock.current = true;
    setBusy(true);
    setError(null);
    try {
      await createSupabaseBrowserClient().rpc('merchant_set_modifier_option_available', {
        p_option_id: option.id, p_available: available, ...(duration !== undefined && { p_duration_minutes: duration }),
      });
    } catch {
      // A committed update can lose its response. Read the current option before offering another write.
    } finally {
      stockLock.current = false;
      if (mounted.current) {
        stockIntent.current = { id: option.id, available, timed: duration !== undefined };
        setTimerFor(null);
        setLoading(true);
        setBusy(false);
        refresh();
      }
    }
  }

  async function remove(group: ChoiceGroup) {
    if (!editable || removing !== group.id || stockLock.current) return;
    stockLock.current = true;
    setBusy(true);
    try {
      const { data, error } = await createSupabaseBrowserClient().from('modifiers')
        .delete().eq('item_id', itemId).eq('id', group.id).select('id');
      if (error || data?.length !== 1) throw error ?? new Error('No group removed');
      setRemoving(null);
      refresh();
    } catch {
      setError('delete');
    } finally {
      stockLock.current = false;
      setBusy(false);
    }
  }

  return <div dir={direction} lang={language} className="border-b border-line px-3 pb-2 text-sm">
    <button className={button} type="button" aria-expanded={open} aria-controls={panelId} disabled={!!editing}
      aria-label={`${text('Choices for', 'اختيارات')} ${itemName}`} onClick={() => setOpen(!open)}>{text('Choices & extras', 'اختيارات وإضافات')}</button>
    {open && <div id={panelId} className="mt-2 space-y-3 bg-bg p-3">
      {loading ? <p role="status">{text('Loading choices…', 'جارٍ تحميل الاختيارات…')}</p> :
        error === 'load' ? <p role="alert">{text('Could not load choices.', 'تعذّر تحميل الاختيارات.')} <button className={button} onClick={refresh}>{text('Retry', 'إعادة المحاولة')}</button></p> :
        editing ? <GroupForm key={editing.id} initial={editing} itemId={itemId} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> :
        <>
          {!groups.length && <p>{text('No choice groups yet.', 'لا توجد مجموعات اختيارات بعد.')}</p>}
          {groups.map(g => <section key={g.id} className="space-y-2">
            <h3 className="font-bold"><bdi>{g.name}</bdi></h3>
            {g.modifier_options.map(o => <div key={o.id} className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span><bdi>{o.name}</bdi> · {o.price_delta_egp} {text('EGP', 'ج.م.')}{o.max_quantity > 1 && <> · {text('Maximum per item', 'الحد الأقصى لكل صنف')} {o.max_quantity}</>}</span>
                <div className="flex flex-wrap gap-2">
                  <button className={button} disabled={busy} aria-pressed={o.is_available} aria-label={`${text('In stock', 'متوفر')} · ${o.name}`} onClick={() => setStock(o, !o.is_available)}>{o.is_available ? text('In stock', 'متوفر') : text('Sold out', 'غير متوفر')}</button>
                  <button className={button} disabled={busy} aria-expanded={timerFor === o.id} aria-label={`${text('Restock timer', 'مؤقت التوفر')} · ${o.name}`} onClick={() => { setMinutes('30'); setTimerFor(timerFor === o.id ? null : o.id); }}>{text('Restock timer', 'مؤقت التوفر')}</button>
                </div>
              </div>
              {!o.is_available && o.restock_at && <p role="status">{text('Available again at', 'يتوفر مرة أخرى في')} <time dateTime={o.restock_at}>{new Date(o.restock_at).toLocaleString(language, { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' })}</time> {text('(Cairo)', '(القاهرة)')}</p>}
              {timerFor === o.id && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
                event.preventDefault();
                const duration = Number(minutes);
                if (Number.isInteger(duration) && duration >= 1 && duration <= 10080) void setStock(o, false, duration);
              }}>
                <label>{text('Sold out for (minutes)', 'مدة عدم التوفر (دقائق)')}<input className={input} type="number" min="1" max="10080" step="1" required value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
                <button type="submit" className={button} disabled={busy}>{text('Set timer', 'ضبط المؤقت')}</button>
                {!o.is_available && o.restock_at && <button type="button" className={button} disabled={busy} onClick={() => setStock(o, false)}>{text('Keep sold out until I restock', 'إبقاء الاختيار غير متوفر حتى أفعّله')}</button>}
              </form>}
            </div>)}
            {editable && (removing === g.id ? <div className="space-y-2">
              <p>{text('Remove this group and its choices from future orders?', 'هل تريد حذف المجموعة واختياراتها من الطلبات القادمة؟')}</p>
              <div className="flex gap-2"><button className={button} disabled={busy} onClick={() => setRemoving(null)}>{text('Cancel', 'إلغاء')}</button>
                <button className={button} disabled={busy} onClick={() => remove(g)}>{text('Confirm removal', 'تأكيد الحذف')}</button></div>
            </div> : <div className="flex gap-2">
              <button className={button} disabled={busy} onClick={() => setEditing(g)}>{text('Edit group', 'تعديل المجموعة')}</button>
              <button className={button} disabled={busy} onClick={() => setRemoving(g.id)}>{text('Remove group', 'حذف المجموعة')}</button>
            </div>)}
          </section>)}
          {error === 'delete' && <p role="alert">{text('Could not confirm removal. Refresh to check the current menu.', 'تعذر تأكيد الحذف. حدّث البيانات للتحقق من القائمة.')} <button className={button} onClick={refresh}>{text('Refresh', 'تحديث')}</button></p>}
          {error === 'stock' && <p role="alert">{text('Current stock differs from the requested change.', 'التوفر الحالي يختلف عن التغيير المطلوب.')} <button className={button} onClick={refresh}>{text('Refresh', 'تحديث')}</button></p>}
          {editable && <button className={button} onClick={() => setEditing({ id: crypto.randomUUID(), name: '', style: 'list', required: false, min_select: 0, max_select: 1, sort_order: 0, modifier_options: [newOption(0)] })}>{text('Add choice group', 'إضافة مجموعة اختيارات')}</button>}
        </>}
    </div>}
  </div>;
}
