'use client';

import { useState } from 'react';
import { loginMessage, type PartnerKind } from '@/lib/loginLinks';
import { whatsAppDigits, whatsAppLink } from '@/lib/resultMessages';

/** A login just made: a private link to send, or the password itself, shown once. */
export interface Issued {
  kind: PartnerKind;
  who: string;
  phone: string | null;
  recordId: string;
  profileId?: string;
  email: string;
  linkToken?: string;
  password?: string;
}

const plain = 'rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50';
const strong = 'rounded-lg bg-ink px-4 py-2 text-sm font-bold text-white';

export function LoginCard({ issued, busy, onShowHere, onClose }: {
  issued: Issued; busy: boolean; onShowHere: () => void; onClose: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (what: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); } catch { setCopied('failed'); }
  };
  const token = issued.linkToken;
  return (
    <div role="status" className="rounded-2xl border-2 border-green-300 bg-green-50 p-4">
      {token ? <>
        <p className="text-lg font-bold">Login ready. Send it to {issued.who}</p>
        <p className="mt-1 text-sm text-ink2">
          {whatsAppDigits(issued.phone) ? 'WhatsApp opens with the message written. You press Send there.' : 'WhatsApp opens with the message written. Pick their chat, then press Send.'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a className={strong} target="_blank" rel="noopener noreferrer" href={whatsAppLink(issued.phone, loginMessage(issued.kind, token, true))}>Send in Arabic</a>
          <a className={strong} target="_blank" rel="noopener noreferrer" href={whatsAppLink(issued.phone, loginMessage(issued.kind, token, false))}>Send in English</a>
          <button type="button" className={plain} onClick={() => void copy('message', loginMessage(issued.kind, token, true))}>{copied === 'message' ? 'Copied' : 'Copy Arabic message'}</button>
        </div>
        <p className="mt-3 text-sm text-ink2">
          The link shows them their login and the next steps. It is only for them, and ends when they sign in, or after 3 days. There is no password in the message.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={plain} disabled={busy} onClick={onShowHere}>They are with me: show the login here</button>
          <button type="button" className={plain} onClick={onClose}>Close</button>
        </div>
      </> : <>
        <p className="text-lg font-bold">Login for {issued.who}</p>
        <p className="mt-1 text-sm text-ink2">Type it into their phone now. The password is shown once.</p>
        <dl className="mt-3 space-y-2" dir="ltr">
          {[['Email', issued.email], ['Password', issued.password ?? '']].map(([name, value]) => (
            <div key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <dt className="w-20 text-sm font-semibold">{name}</dt>
              <dd className="min-w-0 select-all break-all font-mono text-lg">{value}</dd>
              <button type="button" className={plain} aria-label={`Copy ${name.toLowerCase()}`} onClick={() => void copy(name, value)}>{copied === name ? 'Copied' : 'Copy'}</button>
            </div>
          ))}
        </dl>
        <button type="button" className={`mt-3 ${plain}`} onClick={onClose}>Close</button>
      </>}
      {copied === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700">Could not copy. Select the text instead.</p>}
    </div>
  );
}
