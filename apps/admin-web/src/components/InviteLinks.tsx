'use client';

import { useState } from 'react';
import { signUpLink, signUpMessage, type PartnerKind } from '@/lib/loginLinks';
import { whatsAppLink } from '@/lib/resultMessages';

/** The public sign-up link, for anyone. It holds nothing private and gives no login. */
export function InviteLinks({ kind }: { kind: PartnerKind }) {
  const [copied, setCopied] = useState(false);
  const btn = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold';
  return (
    <section className="rounded-2xl border border-line bg-white p-4">
      <h2 className="font-bold">{kind === 'driver' ? 'Invite a new driver' : 'Invite a new restaurant'}</h2>
      <p className="mt-1 text-sm text-ink2">{kind === 'driver' ? 'One link for anyone. They apply on their phone and appear below.' : 'One link for any restaurant. The owner signs up on their phone and appears in this queue.'}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a className={btn} target="_blank" rel="noopener noreferrer" href={whatsAppLink(null, signUpMessage(kind, true))}>WhatsApp in Arabic</a>
        <a className={btn} target="_blank" rel="noopener noreferrer" href={whatsAppLink(null, signUpMessage(kind, false))}>WhatsApp in English</a>
        <button type="button" className={btn} onClick={async () => {
          try { await navigator.clipboard.writeText(signUpLink(kind, true)); setCopied(true); } catch { window.prompt('Copy this link', signUpLink(kind, true)); }
        }}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
    </section>
  );
}
