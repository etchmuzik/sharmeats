'use client';

import { useId, useState } from 'react';

export interface CookService {
  service: 'meals' | 'chef';
  state: 'waiting' | 'live' | 'paused';
  health_valid_until: string | null;
  pause_reason: string | null;
  upcoming: number;
}
/** With the certificate, or without it while the switch on Partners lets papers follow. */
export type ServiceChecks = { payment: true; terms: true } & ({ identity: true; health_certificate: true; health_valid_until: string } | { health_valid_until?: undefined });

export const SERVICE_NAME = { meals: 'Homemade meals', chef: 'Private chef' } as const;
const STATE = { waiting: 'Not approved yet', live: 'Live', paused: 'Paused' } as const;
/** What the admin confirms with their own eyes. Nothing is ticked for them. */
const CHECKS = [
  ['identity', 'Saw their ID, and the name matches'],
  ['health_certificate', 'Saw a valid health certificate in their name'],
  ['payment', 'Agreed how they are paid, and the commission'],
  ['terms', 'They accepted our terms'],
] as const;
type Check = typeof CHECKS[number][0];
const btn = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());

/** One service of one cook. Approving or pausing it never touches the other. */
export function ServiceReview({ who, item, disabled, papersLater = false, onApprove, onPause }: {
  who: string; item: CookService; disabled: boolean; papersLater?: boolean;
  onApprove: (checks: ServiceChecks) => void; onPause: (reason: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(item.state === 'waiting');
  const [seen, setSeen] = useState<Partial<Record<Check, boolean>>>({});
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const name = SERVICE_NAME[item.service];
  const today = cairoToday();
  const ended = item.health_valid_until !== null && item.health_valid_until < today;
  const late = papersLater && !seen.identity && !seen.health_certificate && !until;
  const missing = [
    ...CHECKS.filter(([key]) => !seen[key] && !(late && (key === 'identity' || key === 'health_certificate'))).map(([, label]) => label),
    ...(late || until > today ? [] : ['The date the certificate is valid until']),
  ];
  const approveLabel = item.state === 'live' ? `Save new certificate for ${name.toLowerCase()}` : `Approve ${name.toLowerCase()}`;

  return (
    <section aria-label={`${name} for ${who}`} className="space-y-3 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{name}</h3>
        <span className="text-sm font-semibold">{item.state === 'live' && ended ? 'Stopped, certificate ended' : STATE[item.state]}</span>
      </div>
      {item.health_valid_until && <p className={ended ? 'text-sm font-semibold text-red-700' : 'text-sm text-ink2'}>
        {ended ? `The health certificate ended on ${item.health_valid_until}. ${item.state === 'live' ? 'Nobody can book this service until you save the new one. Agreed bookings stay.' : ''}`
          : `Health certificate valid until ${item.health_valid_until}`}</p>}
      {item.state === 'paused' && <p className="text-sm">Paused because: {item.pause_reason}</p>}
      {item.upcoming > 0 && <p className="text-sm">{item.upcoming} agreed {item.upcoming === 1 ? 'booking is' : 'bookings are'} still coming up.{item.state === 'paused' && ' Call the customer if it should not go ahead.'}</p>}

      {item.state !== 'waiting' && !open && <button type="button" className={btn} disabled={disabled} onClick={() => setOpen(true)}>
        {item.state === 'paused' ? `Check ${name.toLowerCase()} again` : 'Add a new certificate'}</button>}
      {open && <fieldset className="space-y-2" disabled={disabled}>
        <legend className="text-sm text-ink2">Tick only what you checked yourself</legend>
        {papersLater && <p className="text-sm">The ID and the certificate can follow later. Leave both and the date empty, or fill in all three.</p>}
        {CHECKS.map(([key, label]) => <label key={key} className="flex min-h-[44px] items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5" checked={!!seen[key]} onChange={e => setSeen(s => ({ ...s, [key]: e.target.checked }))} />{label}</label>)}
        <label className="block text-sm">Certificate valid until
          <input type="date" min={today} value={until} onChange={e => setUntil(e.target.value)} className="mt-1 block min-h-[44px] rounded-lg border border-line bg-white px-3" /></label>
        <button type="button" disabled={disabled || missing.length > 0} aria-describedby={`${id}-missing`}
          className="w-full rounded-lg bg-ink px-4 py-3 font-semibold text-white disabled:opacity-50 sm:w-auto"
          onClick={() => onApprove(late ? { payment: true, terms: true } : { identity: true, health_certificate: true, payment: true, terms: true, health_valid_until: until })}>{approveLabel}</button>
        <p id={`${id}-missing`} className="text-sm text-ink2">{missing.length > 0 && `Still needed: ${missing.join('; ')}`}</p>
      </fieldset>}

      {item.state === 'live' && <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[200px] flex-1 text-sm">Reason to pause {name.toLowerCase()}
          <input value={reason} maxLength={300} disabled={disabled} onChange={e => setReason(e.target.value)} className="mt-1 block min-h-[44px] w-full rounded-lg border border-line bg-white px-3" /></label>
        <button type="button" className={btn} disabled={disabled || reason.trim().length < 6} onClick={() => onPause(reason.trim())}>Pause {name.toLowerCase()}</button>
      </div>}
    </section>
  );
}
