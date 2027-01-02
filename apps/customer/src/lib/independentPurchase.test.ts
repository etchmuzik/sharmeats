import { describe, expect, it } from 'vitest';
import { isIndependentPurchase } from './independentPurchase';
import { trackingCopy } from './trackingCopy';
import en from '../i18n/locales/en.json';
import ar from '../i18n/locales/ar.json';
import de from '../i18n/locales/de.json';
import itLocale from '../i18n/locales/it.json';
import ru from '../i18n/locales/ru.json';

const branches = [
  '74e068df-c8d1-5fb0-af29-f99a381a7e1f',
  '8881c5bb-3e17-570f-8d4f-f96957e626d7',
  '783ea071-1baa-511e-877b-0ab3f66b448b',
  '5e9092e7-0234-5e53-9e49-caeee7b711eb',
];

describe('managed restaurant routing', () => {
  it.each(branches)('preserves internal handling for %s', restaurantId => {
    expect(isIndependentPurchase(restaurantId)).toBe(true);
  });

  it.each([null, undefined, '', 'Pizza Hut', 'sharm-eats-market-naama', branches[0] + 'x'])(
    'does not match other venues by brand or prefix (%s)', restaurantId => {
      expect(isIndependentPurchase(restaurantId)).toBe(false);
    });

  it('keeps the team responsible throughout tracking, order help, chat and substitutions', () => {
    const translate = (key: string) => key;
    const copy = trackingCopy(translate, 'food', branches[0]);
    expect(copy('order.statusAccepted')).toBe('purchase.accepted');
    expect(copy('order.kitchenSees')).toBe('purchase.notes');
    expect(copy('chat.restaurant')).toBe('purchase.team');
    expect(copy('order.getHelp')).toBe('purchase.support');
    expect(copy('order.declineReason')).toBe('purchase.declined');
    expect(copy('inbox.kitchenReply')).toBe('purchase.reply');
    expect(copy('substitution.pending')).toBe('purchase.replacement');
    expect(copy('order.callDriver')).toBe('order.callDriver');
    expect(trackingCopy(translate, 'food', 'partner')('order.statusAccepted')).toBe('order.statusAccepted');
    expect(trackingCopy(translate, 'grocery', 'shop')('order.statusAccepted')).toBe('grocery.order.statusAccepted');
  });

  it.each([en, ar, de, itLocale, ru])('omits internal pricing and pickup notices in every language', locale => {
    for (const key of ['badge', 'service', 'pricing', 'terms', 'checkout']) {
      expect(Object.keys(locale)).not.toContain('purchase.' + key);
    }
    for (const [key, text] of Object.entries(locale)) {
      if (key.startsWith('purchase.')) {
        expect(text.trim()).not.toHaveLength(0);
        expect(text).not.toMatch(/10\s*%|١٠٪/);
      }
    }
  });
});
