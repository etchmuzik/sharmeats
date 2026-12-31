import { describe, expect, it } from 'vitest';
import { courierCopy } from './text';
import { courierCanCancel, courierError, courierIsOpen, courierStage, wholePounds } from './journey';

describe('parcel progress', () => {
  it('names every server step, and reads an unknown one as a problem for the team', () => {
    expect(['requested', 'offered', 'accepted', 'arrived_pickup', 'picked_up', 'out_for_delivery', 'delivered'].map(courierStage))
      .toEqual(['finding', 'finding', 'coming', 'arrived', 'moving', 'moving', 'delivered']);
    expect(['pickup_failed', 'custody_exception', 'lost', 'something_new'].map(courierStage)).toEqual(['team', 'team', 'team', 'team']);
    expect(courierStage('delivery_failed')).toBe('returning');
  });

  it('keeps following a parcel that is coming back, and stops at the end', () => {
    expect(courierIsOpen('returning')).toBe(true);
    expect(courierIsOpen('something_new')).toBe(true);
    expect(['delivered', 'returned', 'cancelled', 'lost'].some(courierIsOpen)).toBe(false);
  });

  it('offers cancelling only before the rider is at the door', () => {
    expect(['requested', 'offered', 'accepted'].every(courierCanCancel)).toBe(true);
    expect(['arrived_pickup', 'out_for_delivery', 'delivered'].some(courierCanCancel)).toBe(false);
  });
});

describe('courierError', () => {
  it('maps server codes and never repeats unknown text', () => {
    expect(courierError({ message: 'OUT_OF_SERVICE_AREA' })).toBe('errArea');
    expect(courierError({ message: 'QUOTE_EXPIRED' })).toBe('errPrice');
    expect(courierError({ message: 'STALE_JOB_STATE: at accepted/v3' })).toBe('errChanged');
    expect(courierError(new Error('relation "x" does not exist'))).toBe('errGeneral');
    expect(courierError(null)).toBe('errGeneral');
  });
});

describe('wholePounds', () => {
  it('accepts Arabic digits and refuses anything unclear', () => {
    expect(wholePounds('1,500')).toBe(1500);
    expect(wholePounds('١٥٠٠')).toBe(1500);
    expect(wholePounds('0')).toBe(0);
    expect(['', '-5', '1.5', 'abc'].map(wholePounds)).toEqual([null, null, null, null]);
  });
});

describe('courier copy', () => {
  it('has every line in every language, with the same blanks to fill', () => {
    const blanks = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    const english = Object.entries(courierCopy.en);
    for (const locale of ['ar', 'ru', 'it', 'de'] as const) {
      expect(Object.keys(courierCopy[locale]).sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, text] of english) {
        const other = courierCopy[locale][key as keyof typeof courierCopy.en];
        expect(other.trim().length, `${locale}.${key}`).toBeGreaterThan(0);
        expect(blanks(other), `${locale}.${key}`).toEqual(blanks(text));
      }
    }
  });
});
