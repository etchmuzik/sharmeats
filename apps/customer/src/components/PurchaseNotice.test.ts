import { describe, expect, it, vi } from 'vitest';
import { PurchaseNotice } from './PurchaseNotice';
import { isIndependentPurchase } from '../lib/independentPurchase';
import { trackingCopy } from '../lib/trackingCopy';
import en from '../i18n/locales/en.json';
import ar from '../i18n/locales/ar.json';
import de from '../i18n/locales/de.json';
import itLocale from '../i18n/locales/it.json';
import ru from '../i18n/locales/ru.json';

vi.mock('react-native', () => ({ Text: 'Text', View: 'View' }));
vi.mock('../themeProvider', () => ({ makeStyles: () => () => ({}) }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({ text: {} }) }));
vi.mock('../i18n', () => ({ useT: () => (key: string) => key }));

const branches = [
  '74e068df-c8d1-5fb0-af29-f99a381a7e1f',
  '8881c5bb-3e17-570f-8d4f-f96957e626d7',
  '783ea071-1baa-511e-877b-0ab3f66b448b',
  '5e9092e7-0234-5e53-9e49-caeee7b711eb',
];

describe('independent purchase disclosure', () => {
  it.each(branches)('discloses the service, included markup and confirmation for %s', restaurantId => {
    expect(isIndependentPurchase(restaurantId)).toBe(true);
    expect(PurchaseNotice({ restaurantId, variant: 'badge' })?.props.children).toBe('purchase.badge');
    const [service, pricing, terms] = PurchaseNotice({ restaurantId })!.props.children;
    expect([service, pricing, terms].map(element => element.props.children))
      .toEqual(['purchase.service', 'purchase.pricing', 'purchase.terms']);
    const receipt = PurchaseNotice({ restaurantId, variant: 'receipt' })!.props.children;
    expect(receipt[1].props.children).toBe('purchase.pricing');
    expect(receipt[2]).toBeFalsy();
  });

  it.each([null, undefined, '', 'Pizza Hut', 'sharm-eats-market-naama', branches[0] + 'x'])(
    'does not match other venues by brand or prefix (%s)', restaurantId => {
      expect(isIndependentPurchase(restaurantId)).toBe(false);
      expect(PurchaseNotice({ restaurantId })).toBeNull();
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

  it.each([en, ar, de, itLocale, ru])('discloses the same rate on the menu and at checkout in every language', locale => {
    for (const text of [locale['purchase.pricing'], locale['purchase.checkout']]) {
      expect(text).toMatch(/10\s*%|١٠٪/);
    }
    for (const key of Object.keys(en).filter(key => key.startsWith('purchase.'))) {
      expect(locale[key as keyof typeof en].trim()).not.toHaveLength(0);
    }
  });
});
