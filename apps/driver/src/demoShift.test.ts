import { describe, expect, it } from 'vitest';
import { createDemoShift, demoShiftReducer, getDemoShiftView } from './demoShift';
import type { DemoShiftState } from './demoShift';

const now = Date.UTC(2026, 0, 1);
const goOnline = (state = createDemoShift()) => demoShiftReducer(state, { type: 'setOnline', online: true, now });

function offerFor(state: DemoShiftState) {
  const offer = getDemoShiftView(state, 'en').offer;
  if (!offer) throw new Error('Expected a sample offer');
  return offer;
}

function completeOffer(state: DemoShiftState): DemoShiftState {
  const jobId = offerFor(state).order_id;
  for (const type of ['accept', 'pickup', 'depart', 'deliver'] as const) {
    state = demoShiftReducer(state, { type, jobId, now });
  }
  return state;
}

describe('demo shift', () => {
  it('starts offline and reveals only an offer before acceptance', () => {
    const initial = createDemoShift();
    expect(getDemoShiftView(initial, 'en')).toMatchObject({ online: false, finished: false, job: null, offer: null });
    const state = goOnline(initial);
    expect(offerFor(state)).toMatchObject({ status: 'offered', restaurant_name: 'Lantern Kitchen', dropoff_zone: 'Naama Bay' });
    expect(getDemoShiftView(state, 'en').job).toBeNull();
    expect(offerFor(state)).not.toHaveProperty('address_snapshot');
  });

  it('switches sample language during a job without changing the order or exposing contacts', () => {
    const ready = goOnline();
    const jobId = offerFor(ready).order_id;
    const accepted = demoShiftReducer(ready, { type: 'accept', jobId, now });
    const en = getDemoShiftView(accepted, 'en').job;
    const ar = getDemoShiftView(accepted, 'ar').job;
    expect(en).toMatchObject({ id: jobId, status: 'ready', customer_phone: null, dropoff_geo: null, restaurant_geo: null, payment_method: 'cash_on_delivery', total_egp: 155 });
    expect(ar).toMatchObject({ id: jobId, restaurant_name: 'مطبخ الفانوس', items: [{ name: 'راب فراخ مشوية' }], address_snapshot: { hotelName: 'فندق فانوس النخيل' } });
    expect(getDemoShiftView(accepted, 'ar').offer).toBeNull();
  });

  it('settles each delivery once, distinguishes card and cash, and stops offering after two', () => {
    const next = completeOffer(goOnline());
    expect(next.earnings).toEqual({ todayTotal: 35, todayCount: 1, todayTips: 7, codOwed: 155 });
    const jobId = offerFor(next).order_id;
    const accepted = demoShiftReducer(next, { type: 'accept', jobId, now });
    expect(getDemoShiftView(accepted, 'ar').job).toMatchObject({ payment_method: 'card', payment_status: 'paid', items: [{ name: 'فطيرة زعتر' }] });
    const done = completeOffer(next);
    expect(getDemoShiftView(done, 'en')).toMatchObject({ finished: true, offer: null, job: null, earnings: { todayTotal: 67, todayCount: 2, todayTips: 7, codOwed: 155 } });
    expect(demoShiftReducer(done, { type: 'deliver', jobId, now })).toBe(done);
  });

  it('ignores early expiry, treats a late acceptance as expiry, and gives declined jobs no earnings', () => {
    const first = goOnline();
    const offer = offerFor(first);
    expect(demoShiftReducer(first, { type: 'expire', jobId: offer.order_id, now })).toBe(first);
    if (!offer.offer_expires_at) throw new Error('Expected a timed sample offer');
    const deadline = Date.parse(offer.offer_expires_at);
    const next = demoShiftReducer(first, { type: 'accept', jobId: offer.order_id, now: deadline });
    expect(next).toEqual(demoShiftReducer(first, { type: 'expire', jobId: offer.order_id, now: deadline }));
    expect(demoShiftReducer(first, { type: 'expire', jobId: offer.order_id, now: deadline - 499 }).index).toBe(1);
    expect(demoShiftReducer(next, { type: 'decline', jobId: offer.order_id, now: deadline })).toBe(next);
    const finished = demoShiftReducer(next, { type: 'decline', jobId: offerFor(next).order_id, now: deadline });
    expect(getDemoShiftView(finished, 'ar')).toMatchObject({ finished: true, earnings: createDemoShift().earnings });
  });

  it('rejects repeated and out-of-order delivery actions', () => {
    let state = goOnline();
    const jobId = offerFor(state).order_id;
    for (const type of ['pickup', 'depart', 'deliver'] as const) {
      expect(demoShiftReducer(state, { type, jobId, now })).toBe(state);
    }
    for (const type of ['accept', 'pickup', 'depart'] as const) {
      state = demoShiftReducer(state, { type, jobId, now });
      expect(demoShiftReducer(state, { type, jobId, now })).toBe(state);
    }
  });

  it('invalidates withdrawn offers and stale events from a reset', () => {
    const first = goOnline();
    const oldId = offerFor(first).order_id;
    const offline = demoShiftReducer(first, { type: 'setOnline', online: false, now });
    expect(getDemoShiftView(offline, 'en').offer).toBeNull();
    const back = goOnline(offline);
    expect(offerFor(back).order_id).not.toBe(oldId);
    const reset = demoShiftReducer(back, { type: 'reset' });
    expect(getDemoShiftView(reset, 'en')).toEqual(getDemoShiftView(createDemoShift(), 'en'));
    const fresh = goOnline(reset);
    expect(demoShiftReducer(fresh, { type: 'accept', jobId: offerFor(back).order_id, now })).toBe(fresh);
  });

  it('can finish the active job offline without advertising the next offer until online', () => {
    let state = goOnline();
    const jobId = offerFor(state).order_id;
    state = demoShiftReducer(state, { type: 'accept', jobId, now });
    state = demoShiftReducer(state, { type: 'setOnline', online: false, now });
    for (const type of ['pickup', 'depart', 'deliver'] as const) {
      state = demoShiftReducer(state, { type, jobId, now });
    }
    expect(getDemoShiftView(state, 'en')).toMatchObject({ online: false, job: null, offer: null, finished: false, earnings: { todayCount: 1 } });
    expect(offerFor(goOnline(state)).restaurant_name).toBe('Pebble Bakery');
  });
});
