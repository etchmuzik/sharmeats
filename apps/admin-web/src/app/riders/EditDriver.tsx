'use client';

import { useState } from 'react';
import { ZONES } from '@/lib/types';

export const VEHICLES = [
  { value: 'scooter', label: 'Scooter' },
  { value: 'motorbike', label: 'Motorbike' },
  { value: 'bicycle', label: 'Bicycle' },
  { value: 'car', label: 'Car' },
];

/** What the database answers when it refuses, in words that say what to do. */
export const CHANGE_REFUSED: Record<string, string> = {
  MFA_REQUIRED: 'This needs your authenticator code. Sign out, sign in again with the code, then retry.',
  DRIVER_ON_JOB: 'This driver has an order right now. Finish it or give it to another driver first.',
  DRIVER_HOLDS_CASH: 'This driver’s cash is not settled. Record it on the Cash page first.',
  DRIVER_REMOVED: 'This driver was deleted. Restore them first.',
  DRIVER_NOT_FOUND: 'This driver is no longer here. Refresh the list.',
  RIDER_PHONE_EXISTS: 'Another driver already has this mobile number. Look under deleted drivers too.',
  INVALID_PHONE: 'Enter an Egyptian mobile number starting with 010, 011, 012 or 015.',
  INVALID_NAME: 'Enter the full name (2 to 80 letters).',
  INVALID_VEHICLE: 'Pick a vehicle. A plate can have up to 20 characters.',
  INVALID_AREA: 'Pick an area from the list.',
  APPLICATION_LINKED: 'This request already has a driver login. Edit or delete the driver in the list below.',
  APPLICATION_NOT_FOUND: 'This request is no longer here. Refresh the list.',
};

export interface Details { name: string; phone: string; vehicle: string; plate?: string; area?: string }

/** One small form for a driver (with a plate) and a driver request (with an area). */
export function EditDriver({ who, start, note, busy, onSave, onCancel }: {
  who: string; start: Details; note: string; busy: boolean; onSave: (next: Details) => void; onCancel: () => void;
}) {
  const [form, setForm] = useState(start);
  const input = 'mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm';
  const areas = [...ZONES as readonly string[], 'other'];
  return (
    <form aria-label={`Edit ${who}`} className="w-full space-y-3 rounded-lg border border-line p-3" onSubmit={e => { e.preventDefault(); if (!busy) onSave(form); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Full name<input className={input} value={form.name} maxLength={80} required onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label className="text-sm">Mobile number<input className={input} type="tel" dir="ltr" value={form.phone} required onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
        <label className="text-sm">Vehicle<select className={input} value={form.vehicle} onChange={e => setForm({ ...form, vehicle: e.target.value })}>{VEHICLES.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}</select></label>
        {form.plate !== undefined && <label className="text-sm">Plate number<input className={input} value={form.plate} maxLength={20} onChange={e => setForm({ ...form, plate: e.target.value })} /></label>}
        {form.area !== undefined && <label className="text-sm">Area<select className={input} value={form.area} onChange={e => setForm({ ...form, area: e.target.value })}>
          {!areas.includes(form.area) && <option value={form.area}>{form.area || 'Not provided'}</option>}
          {areas.map(a => <option key={a} value={a}>{a.replace(/_/g, ' ')}</option>)}
        </select></label>}
      </div>
      <p className="text-xs text-ink2">{note}</p>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50">Save changes</button>
        <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50">Cancel</button>
      </div>
    </form>
  );
}
