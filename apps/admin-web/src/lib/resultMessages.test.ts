import { expect, it } from 'vitest';
import { resultText, whatsAppDigits, whatsAppLink, type ResultKind } from './resultMessages';

it('accepts Egyptian mobiles in the forms admins and owners type them', () => {
  for (const phone of ['01000000000', '+20 100 000 0000', '00201000000000', '1000000000', '٠١٠٠٠٠٠٠٠٠٠']) {
    expect(whatsAppDigits(phone)).toBe('201000000000');
  }
  for (const phone of ['0693600000', '+971500000000', '', null, undefined, '010000']) expect(whatsAppDigits(phone)).toBeNull();
});

it('opens the right chat with the message filled in, or the contact picker without a mobile', () => {
  const text = resultText({ kind: 'claim_rejected', reason: 'Please call us & bring your card' }, false);
  const link = new URL(whatsAppLink('01000000000', text));
  expect(link.origin + link.pathname).toBe('https://wa.me/201000000000');
  expect(link.searchParams.get('text')).toBe(text);
  expect(text).toContain('Reason: Please call us & bring your card.');
  expect(whatsAppLink('0693600000', 'x')).toBe('https://wa.me/?text=x');
});

it('has both languages for every result and never mentions a login or password value', () => {
  const kinds: ResultKind[] = ['restaurant_live', 'restaurant_rejected', 'claim_approved', 'claim_rejected',
    'rider_approved', 'rider_login', 'rider_needs_info', 'rider_not_accepted', 'document_rejected',
    'cook_live', 'cook_sent_back', 'cook_paused'];
  for (const kind of kinds) {
    const en = resultText({ kind }, false);
    const ar = resultText({ kind }, true);
    expect(en).toMatch(/^Hello, this is Sharm Eats\./);
    expect(ar).toMatch(/^أهلاً، معاك شرم إيتس\./);
    expect(en + ar).not.toMatch(/undefined|null|password/i);
  }
});

it('names the document type and the admin reason only', () => {
  const driver = resultText({ kind: 'document_rejected', subject: 'driver', document: 'vehicle_reg', reason: 'photo is blurred' }, false);
  expect(driver).toContain('vehicle registration in the Driver app. Reason: photo is blurred.');
  expect(resultText({ kind: 'document_rejected', subject: 'restaurant', document: 'tax_card' }, true)).toContain('البطاقة الضريبية');
});

it('writes a ready-made reason in the language of each message', () => {
  const message = { kind: 'document_rejected', subject: 'driver', document: 'national_id', reason: 'سبب بالعربي\nReason in English' } as const;
  expect(resultText(message, true)).toContain('السبب: سبب بالعربي.');
  expect(resultText(message, true)).not.toContain('Reason in English');
  expect(resultText(message, false)).toContain('Reason: Reason in English.');
});
