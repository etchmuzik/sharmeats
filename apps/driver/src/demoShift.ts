import type { Locale } from './i18n';
import type { Assignment, EarningsSummary, Job } from './jobs';
import { secondsRemaining } from './offerUrgency';

type ActiveStage = 'ready' | 'picked_up' | 'out_for_delivery';

interface SampleCopy {
  restaurant: string;
  zone: string;
  address: Job['address_snapshot'];
  item: string;
}

interface SampleDelivery {
  code: string;
  fee: number;
  tip: number;
  subtotal: number;
  payment: Job['payment_method'];
  copy: Record<Locale, SampleCopy>;
}

const samples: readonly SampleDelivery[] = [
  {
    code: 'DEMO-01', fee: 28, tip: 7, subtotal: 120, payment: 'cash_on_delivery',
    copy: {
      en: {
        restaurant: 'Lantern Kitchen', zone: 'Naama Bay', item: 'Grilled chicken wrap',
        address: { kind: 'hotel', label: 'Palm Lantern Hotel', hotelName: 'Palm Lantern Hotel', roomNumber: '204', handoff: 'reception' },
      },
      ar: {
        restaurant: 'مطبخ الفانوس', zone: 'خليج نعمة', item: 'راب فراخ مشوية',
        address: { kind: 'hotel', label: 'فندق فانوس النخيل', hotelName: 'فندق فانوس النخيل', roomNumber: '٢٠٤', handoff: 'reception' },
      },
    },
  },
  {
    code: 'DEMO-02', fee: 32, tip: 0, subtotal: 95, payment: 'card',
    copy: {
      en: {
        restaurant: 'Pebble Bakery', zone: 'Hadaba', item: 'Thyme flatbread',
        address: { kind: 'street', label: 'Lantern Lane, building 4', streetText: 'Lantern Lane', building: '4', apartment: '3' },
      },
      ar: {
        restaurant: 'مخبز الحصى', zone: 'الهضبة', item: 'فطيرة زعتر',
        address: { kind: 'street', label: 'حارة الفانوس، عمارة ٤', streetText: 'حارة الفانوس', building: '٤', apartment: '٣' },
      },
    },
  },
];

export interface DemoShiftState {
  online: boolean;
  index: number;
  offerNumber: number;
  stage: 'idle' | 'offered' | ActiveStage;
  expiresAt: number;
  earnings: EarningsSummary & { codOwed: number };
}

export type DemoShiftAction =
  | { type: 'setOnline'; online: boolean; now: number }
  | { type: 'accept' | 'decline' | 'expire' | 'pickup' | 'depart' | 'deliver'; jobId: string; now: number }
  | { type: 'reset' };

export function createDemoShift(): DemoShiftState {
  return {
    online: false, index: 0, offerNumber: 0, stage: 'idle', expiresAt: 0,
    earnings: { todayTotal: 0, todayCount: 0, todayTips: 0, codOwed: 0 },
  };
}

function jobId(state: DemoShiftState): string {
  return `demo-delivery-${state.offerNumber}`;
}

function offerIfAvailable(state: DemoShiftState, now: number): DemoShiftState {
  if (!state.online || !samples[state.index] || state.stage !== 'idle') return state;
  return { ...state, stage: 'offered', expiresAt: now + 120_000, offerNumber: state.offerNumber + 1 };
}

function nextDelivery(state: DemoShiftState, now: number): DemoShiftState {
  return offerIfAvailable({ ...state, index: state.index + 1, stage: 'idle', expiresAt: 0 }, now);
}

export function demoShiftReducer(state: DemoShiftState, action: DemoShiftAction): DemoShiftState {
  if (action.type === 'reset') {
    // Keep identifiers unique for this mounted demo, including across resets.
    return { ...createDemoShift(), offerNumber: state.offerNumber };
  }
  if (action.type === 'setOnline') {
    if (state.online === action.online) return state;
    if (action.online) return offerIfAvailable({ ...state, online: true }, action.now);
    if (state.stage === 'offered') return { ...state, online: false, stage: 'idle', expiresAt: 0 };
    return { ...state, online: false };
  }
  const sample = samples[state.index];
  if (!sample || action.jobId !== jobId(state)) return state;
  switch (action.type) {
    case 'accept':
    case 'expire':
    case 'decline':
      if (state.stage !== 'offered') return state;
      if (action.type === 'decline' || secondsRemaining(state.expiresAt, action.now) === 0) {
        return nextDelivery(state, action.now);
      }
      if (action.type === 'expire') return state;
      return { ...state, stage: 'ready', expiresAt: 0 };
    case 'pickup':
      return state.stage === 'ready' ? { ...state, stage: 'picked_up' } : state;
    case 'depart':
      return state.stage === 'picked_up' ? { ...state, stage: 'out_for_delivery' } : state;
    case 'deliver': {
      if (state.stage !== 'out_for_delivery') return state;
      const pay = sample.fee + sample.tip;
      const collected = sample.payment === 'cash_on_delivery' ? sample.subtotal + pay : 0;
      return nextDelivery({
        ...state,
        earnings: {
          todayTotal: state.earnings.todayTotal + pay,
          todayCount: state.earnings.todayCount + 1,
          todayTips: state.earnings.todayTips + sample.tip,
          codOwed: state.earnings.codOwed + collected,
        },
      }, action.now);
    }
  }
}

export function getDemoShiftView(state: DemoShiftState, locale: Locale): {
  online: boolean; offer: Assignment | null; job: Job | null; earnings: EarningsSummary; finished: boolean;
} {
  const sample = samples[state.index];
  const view = { online: state.online, earnings: state.earnings, finished: !sample };
  if (!sample || state.stage === 'idle') return { ...view, offer: null, job: null };
  const id = jobId(state);
  const copy = sample.copy[locale];
  const payout = { restaurant_name: copy.restaurant, delivery_fee_egp: sample.fee, tip_egp: sample.tip };
  if (state.stage === 'offered') {
    return {
      ...view, job: null,
      offer: { ...payout, id: `offer-${id}`, order_id: id, status: 'offered', offer_expires_at: new Date(state.expiresAt).toISOString(), dropoff_zone: copy.zone },
    };
  }
  return {
    ...view, offer: null,
    job: {
      ...payout, id, short_code: sample.code, status: state.stage, assigned_driver_id: 'demo-driver',
      payment_method: sample.payment, payment_status: sample.payment === 'card' ? 'paid' : 'pending',
      subtotal_egp: sample.subtotal, total_egp: sample.subtotal + sample.fee + sample.tip,
      items: [{ name: copy.item, quantity: 1 }], address_snapshot: { ...copy.address },
      dropoff_geo: null, restaurant_geo: null, customer_phone: null, kitchen_notes: null,
      dropoff_preference: null, dropoff_note: null, eta_at: null,
    },
  };
}
