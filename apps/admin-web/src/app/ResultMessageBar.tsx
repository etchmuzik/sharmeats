'use client';

import { resultText, whatsAppDigits, whatsAppLink, type ResultMessage } from '@/lib/resultMessages';

export interface ReadyResult { who: string; phone: string | null; message: ResultMessage }

/** Shown after a decision. Opens WhatsApp with the message written; the admin presses Send there. */
export function ResultMessageBar({ result, onClose }: { result: ReadyResult; onClose: () => void }) {
  const known = whatsAppDigits(result.phone) !== null;
  const link = 'rounded-lg bg-ink px-3 py-2 text-sm font-bold text-white';
  return (
    <div role="status" className="rounded-2xl border-2 border-green-300 bg-green-50 p-4">
      <p className="font-bold">Tell {result.who} on WhatsApp</p>
      <p className="mt-1 text-sm text-ink2">
        {known ? 'The message is written for you. Check it, then press Send in WhatsApp.'
          : 'No mobile number is saved for them. WhatsApp will ask you to pick the contact.'}
      </p>
      <p dir="rtl" lang="ar" className="mt-2 whitespace-pre-wrap break-words text-sm">{resultText(result.message, true)}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a className={link} target="_blank" rel="noopener noreferrer"
          href={whatsAppLink(result.phone, resultText(result.message, true))}>Arabic message</a>
        <a className={link} target="_blank" rel="noopener noreferrer"
          href={whatsAppLink(result.phone, resultText(result.message, false))}>English message</a>
        <button type="button" onClick={onClose} className="rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold">Close</button>
      </div>
    </div>
  );
}
