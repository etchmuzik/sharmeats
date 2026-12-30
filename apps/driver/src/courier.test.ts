import { describe, expect, it, vi } from 'vitest';
import { courierCode, courierStage, liveOffers, type CourierOffer } from './courier';
import { courierCopy, courierLabel } from './courierCopy';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

describe('parcel steps', () => {
  it('asks for a code at every handover, and only there', () => {
    const steps = ['accepted', 'arrived_pickup', 'out_for_delivery', 'returning'].map(courierStage);
    expect(steps.map(s => [s?.step, s?.needsCode, s?.place])).toEqual([
      ['arrived', false, 'pickup'], ['collect', true, 'pickup'], ['deliver', true, 'dropoff'], ['returned', true, 'pickup'],
    ]);
  });

  it('leaves a parcel the team holds, or a step added later, to the team', () => {
    for (const status of ['custody_exception', 'delivery_recovery_required', 'something_new']) expect(courierStage(status)).toBeNull();
  });
});

describe('courierCode', () => {
  it('reads Arabic digits and refuses an unfinished code', () => {
    expect(courierCode('0421')).toBe('0421');
    expect(courierCode('٠٤٢١')).toBe('0421');
    expect(courierCode('04 21')).toBe('0421');
    for (const text of ['', '042', '04213', 'abcd']) expect(courierCode(text)).toBeNull();
  });
});

it('drops an offer once its time is over', () => {
  const offer = (id: string, expires_at: string) => ({ id, expires_at }) as CourierOffer;
  const now = Date.parse('2026-12-30T12:00:00Z');
  expect(liveOffers([offer('a', '2026-12-30T12:00:30Z'), offer('b', '2026-12-30T12:00:00Z'), offer('c', 'nonsense')], now).map(o => o.id)).toEqual(['a']);
});

it('has every rider line in both languages with the same blanks', () => {
  const blanks = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
  expect(Object.keys(courierCopy.ar).sort()).toEqual(Object.keys(courierCopy.en).sort());
  for (const key of Object.keys(courierCopy.en) as (keyof typeof courierCopy.en)[]) {
    expect(blanks(courierCopy.ar[key]), key).toEqual(blanks(courierCopy.en[key]));
  }
  expect(courierLabel('en', 'earn', { amount: 31 })).toBe('You earn EGP 31');
});
