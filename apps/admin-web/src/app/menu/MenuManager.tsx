'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { menuSnapshot } from '../../../../../packages/dashboard-menu/snapshot';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { ITEM_FLAGS, type ItemFlag, type MenuItem, type MenuSection } from '@/lib/types';
import { Icon } from '../Icon';
import { useToast } from '../Toast';
import { Field, NumberField, TextArea } from './fields';
import { MenuLoadError } from './MenuLoadError';
import { finishMenuLoad, initialMenuLoadState, menuStockAdvisory, startMenuLoad } from './menuLoadState';

export type MenuGuard = { canLeave: () => boolean };

/**
 * Menu manager for one restaurant: sections, each holding items. Every change
 * writes to Supabase under admin RLS and is live in the customer app at once.
 */
export function MenuManager({ restaurantId, listed, guard }: {
  restaurantId: string; listed: boolean; guard?: Ref<MenuGuard>;
}) {
  const { toast } = useToast();
  const [menu, setMenu] = useState(initialMenuLoadState);
  const { sections, items, loading, loadError } = menu;
  const advisory = listed ? menuStockAdvisory(menu, restaurantId) : null;

  const [editing, setEditing] = useState<{ sectionId: string; item: MenuItem | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const editor = useRef<{ dirty: boolean }>(null);

  function canLeave() {
    if (saving) { toast('Wait for the menu update to finish.', 'info'); return false; }
    return !editor.current?.dirty || window.confirm(`Discard unsaved changes to ${editing?.item?.name ?? 'the new item'}?`);
  }
  useImperativeHandle(guard, () => ({ canLeave }));

  function edit(next: typeof editing) {
    if (editing && next && editing.sectionId === next.sectionId && editing.item?.id === next.item?.id) return;
    if (canLeave()) setEditing(next);
  }

  const readVersion = useRef<symbol | null>(null);
  const load = useCallback(async () => {
    const version = Symbol();
    readVersion.current = version;
    setMenu(startMenuLoad);
    try {
      const db = createSupabaseBrowserClient();
      const snapshot = await menuSnapshot<MenuSection, MenuItem>(restaurantId, (table, from, to) =>
        db.from(table).select(table === 'menu_sections'
          ? 'id, restaurant_id, name, sort_order'
          : 'id, restaurant_id, section_id, name, description, price_egp, image, flags, is_available, sort_order', { count: 'exact' })
          .eq('restaurant_id', restaurantId)
          .order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to),
      );
      if (readVersion.current !== version) return;
      setMenu(current => finishMenuLoad(current,
        { data: snapshot.sections, error: null }, { data: snapshot.items, error: null }));
    } catch (error) {
      if (readVersion.current !== version) return;
      setMenu(current => finishMenuLoad(current, { data: null, error }, { data: null, error }));
      toast('Could not refresh the menu. Check your connection and try again.', 'error');
    }
  }, [restaurantId, toast]);

  useEffect(() => {
    void load();
    return () => { readVersion.current = null; };
  }, [load]);

  const addSection = async () => {
    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase.from('menu_sections').insert({
      restaurant_id: restaurantId,
      name: 'New section',
      sort_order: sections.length,
    });
    if (error) return toast(safeDisplayError(error, { fallback: 'Could not update the menu. Please try again.' }), 'error');
    await load();
  };

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink3">Menu</h2>
        <button
          disabled={saving}
          onClick={addSection}
          className="flex min-h-11 items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-semibold hover:border-accent hover:text-accent"
        >
          <Icon name="plus" size={15} /> Add section
        </button>
      </div>

      {advisory && (
        <p role="status" className="rounded-xl border border-line bg-sand px-4 py-3 text-sm text-ink">
          <strong>Check this menu.</strong> {advisory}
        </p>
      )}
      {loading && sections.length === 0 ? (
        <div className="py-6 text-center text-sm text-ink3">Loading menu…</div>
      ) : (
        <>
          {loadError && <MenuLoadError onRetry={() => void load()} />}
          {!loadError && sections.length === 0 ? (
            <div className="py-6 text-center text-sm text-ink3">
              No sections yet. Add one to start building the menu.
            </div>
          ) : (
            sections.map((section) => {
              const entries = items.filter(item => item.section_id === section.id);
              return <SectionBlock
                key={section.id}
                section={section}
                items={entries}
                saving={saving}
                editingId={editing?.item?.id}
                onEdit={item => edit({ sectionId: section.id, item })}
                onChanged={load}
              >
                {editing?.sectionId === section.id && (
                  <ItemEditor
                    key={editing.item?.id ?? 'new'}
                    editor={editor}
                    restaurantId={restaurantId}
                    sectionId={section.id}
                    item={editing.item}
                    sortOrder={entries.length}
                    saving={saving}
                    setSaving={setSaving}
                    onClose={() => edit(null)}
                    onSaved={async () => {
                      setEditing(null);
                      await load();
                    }}
                  />
                )}
              </SectionBlock>;
            })
          )}
        </>
      )}
    </section>
  );
}

function SectionBlock({
  section,
  items,
  saving,
  editingId,
  onEdit,
  onChanged,
  children,
}: {
  section: MenuSection;
  items: MenuItem[];
  saving: boolean;
  editingId?: string;
  onEdit: (item: MenuItem | null) => void;
  children: React.ReactNode;
  onChanged: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(section.name);

  useEffect(() => setName(section.name), [section.name]);

  const renameSection = async () => {
    if (name.trim() === section.name) return;
    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase
      .from('menu_sections')
      .update({ name: name.trim() || 'Section' })
      .eq('id', section.id);
    if (error) return toast(safeDisplayError(error, { fallback: 'Could not update the menu. Please try again.' }), 'error');
    await onChanged();
  };

  const deleteSection = async () => {
    if (!confirm(`Delete section "${section.name}" and all its items?`)) return;
    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase.from('menu_sections').delete().eq('id', section.id);
    if (error) return toast(safeDisplayError(error, { fallback: 'Could not update the menu. Please try again.' }), 'error');
    await onChanged();
  };

  return (
    <div className="rounded-xl border border-line">
      <div className="flex items-center gap-2 border-b border-line bg-bg px-3 py-2">
        <input
          aria-label={`Section name · ${section.name}`}
          disabled={saving}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={renameSection}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-sm font-bold focus-visible:outline-accent"
        />
        <button
          onClick={() => onEdit(null)}
          aria-label={`Add item to ${section.name}`}
          disabled={saving}
          className="flex min-h-11 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10"
        >
          <Icon name="plus" size={13} /> Item
        </button>
        <button
          onClick={deleteSection}
          disabled={saving || Boolean(children)}
          className="ms-2 grid size-11 shrink-0 place-items-center rounded-md px-1.5 py-1 text-ink3 hover:bg-red/10 hover:text-red"
          aria-label={`Delete section ${section.name}`}
        >
          <Icon name="trash" size={14} />
        </button>
      </div>

      <div>
        {items.length === 0 && (
          <div className="px-3 py-4 text-center text-xs text-ink3">No items in this section.</div>
        )}
        {items.map((item) => (
          <ItemRow key={item.id} item={item} saving={saving} editing={editingId === item.id}
            onEdit={() => onEdit(item)} onChanged={onChanged} />
        ))}
      </div>

      {children}
    </div>
  );
}

function ItemRow({
  item,
  saving,
  editing,
  onEdit,
  onChanged,
}: {
  item: MenuItem;
  saving: boolean;
  editing: boolean;
  onEdit: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const { toast } = useToast();

  const toggleAvailable = async () => {
    const supabase = createSupabaseBrowserClient();
    const { error } = await supabase
      .from('menu_items')
      .update({ is_available: !item.is_available })
      .eq('id', item.id);
    if (error) return toast(safeDisplayError(error, { fallback: 'Could not update the menu. Please try again.' }), 'error');
    await onChanged();
  };

  return (
    <div
      className={`flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5 last:border-b-0 ${
        item.is_available ? '' : 'opacity-55'
      }`}
    >
      <div
        className="h-10 w-10 flex-shrink-0 rounded-md bg-sand bg-cover bg-center"
        style={item.image ? { backgroundImage: `url(${item.image})` } : undefined}
      />
      <div className="min-w-0 flex-1 basis-[calc(100%-3rem)] sm:basis-0">
        <div dir="auto" className="break-words text-sm font-semibold">{item.name}</div>
        {item.description && (
          <div className="truncate text-xs text-ink3">{item.description}</div>
        )}
      </div>
      <div className="me-auto text-sm font-bold tabular-nums">{item.price_egp} EGP</div>
      <button
        onClick={toggleAvailable}
        disabled={saving || editing}
        aria-label={`${item.is_available ? 'In stock' : 'Out of stock'} · ${item.name}`}
        aria-pressed={item.is_available}
        className={`min-h-11 min-w-11 rounded-md px-2 py-1 text-[10px] font-bold uppercase ${
          item.is_available ? 'bg-greensoft text-green' : 'bg-sand text-ink3'
        }`}
      >
        {item.is_available ? 'In stock' : 'Out'}
      </button>
      <button
        onClick={onEdit}
        disabled={saving}
        className="grid size-11 place-items-center rounded-md px-1.5 py-1 text-ink3 hover:bg-accent/10 hover:text-accent"
        aria-label={`Edit item ${item.name}`}
      >
        <Icon name="edit" size={15} />
      </button>
    </div>
  );
}

function ItemEditor({
  editor,
  saving,
  setSaving,
  restaurantId,
  sectionId,
  item,
  sortOrder,
  onClose,
  onSaved,
}: {
  editor: Ref<{ dirty: boolean }>;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  restaurantId: string;
  sectionId: string;
  item: MenuItem | null;
  sortOrder: number;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [price, setPrice] = useState(item?.price_egp ?? 0);
  const [image, setImage] = useState(item?.image ?? '');
  const [flags, setFlags] = useState<ItemFlag[]>(item?.flags ?? []);
  const [available, setAvailable] = useState(item?.is_available ?? true);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useImperativeHandle(editor, () => ({
    dirty: name !== (item?.name ?? '') || price !== (item?.price_egp ?? 0)
      || description !== (item?.description ?? '') || image !== (item?.image ?? '')
      || available !== (item?.is_available ?? true) || flags.length !== (item?.flags?.length ?? 0)
      || flags.some(flag => !item?.flags?.includes(flag)),
  }));

  const toggleFlag = (f: ItemFlag) =>
    setFlags((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]));

  const submit = async (remove = false) => {
    if (saving) return;
    if (remove && (!item || !window.confirm(`Delete "${item.name}"?`))) return;
    if (!remove && !name.trim()) return toast('Item name is required', 'error');
    setSaving(true);
    try {
      const table = createSupabaseBrowserClient().from('menu_items');
      const payload = {
        restaurant_id: restaurantId, section_id: sectionId, name: name.trim(), description,
        price_egp: Math.max(0, price), image, flags, is_available: available,
      };
      const { error } = item
        ? await (remove ? table.delete() : table.update(payload)).eq('id', item.id)
        : await table.insert({ ...payload, sort_order: sortOrder });
      if (error) throw error;
      toast(remove ? 'Item deleted' : item ? 'Item updated' : 'Item added', 'success');
      await onSaved();
    } catch (error) {
      toast(safeDisplayError(error, { fallback: 'Could not update the menu. Please try again.' }), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset disabled={saving} className="min-w-0 space-y-3 border-t-2 border-accent/30 bg-bg p-3">
      <h3 ref={heading} tabIndex={-1} className="scroll-mt-24 break-words font-bold">
        {item ? <>Edit item · <bdi>{item.name}</bdi></> : 'New item'}
      </h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <Field label="Item name" value={name} onChange={setName} required />
        </div>
        <NumberField label="Price (EGP)" value={price} onChange={setPrice} />
      </div>
      <TextArea label="Description" value={description} onChange={setDescription} />
      <Field label="Image URL" value={image} onChange={setImage} placeholder="https://… (optional)" />

      <div>
        <span className="mb-1.5 block text-sm font-semibold text-ink2">Flags</span>
        <div className="flex flex-wrap gap-1.5">
          {ITEM_FLAGS.map((f) => {
            const on = flags.includes(f);
            return (
              <button
                key={f}
                type="button"
                onClick={() => toggleFlag(f)}
                aria-pressed={on}
                className={`min-h-11 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                  on ? 'border-sea bg-sea text-white' : 'border-line text-ink3'
                }`}
              >
                {f}
              </button>
            );
          })}
        </div>
      </div>

      <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-ink2">
        <input
          type="checkbox"
          checked={available}
          onChange={(e) => setAvailable(e.target.checked)}
          className="h-4 w-4 accent-green"
        />
        In stock (available to order)
      </label>

      <div className="flex flex-wrap justify-end gap-3 pt-1">
        <button type="button" onClick={onClose}
          className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold text-ink2">
          Cancel
        </button>
        <button type="button" onClick={() => void submit()}
          className="min-h-11 rounded-lg bg-accent px-5 text-sm font-bold text-white disabled:opacity-60">
          {saving ? 'Saving…' : item ? 'Update item' : 'Add item'}
        </button>
      </div>
      {item && (
        <div className="border-t border-line pt-3">
          <button type="button" onClick={() => void submit(true)} aria-label={`Delete item ${item.name}`}
            className="min-h-11 rounded-lg border border-red px-3 text-sm font-semibold text-red">
            Delete
          </button>
        </div>
      )}
    </fieldset>
  );
}
