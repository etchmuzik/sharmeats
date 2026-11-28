import type { KitchenBooking } from '../data/kitchens/types';

export function providerActions(booking: KitchenBooking, now: number) {
  const isMeal = booking.kind === 'meal';
  const start = Date.parse(booking.service_at);
  const end = start + (isMeal ? 0 : (booking.hours ?? 0) * 3600000);
  const future = start > now;
  const awaiting = booking.status === 'requested' || booking.status === 'quoted';
  return {
    status: !future && awaiting ? 'cancelled' as const : booking.status,
    confirmMeal: future && isMeal && booking.status === 'requested',
    sendQuote: future && !isMeal && booking.status === 'requested',
    decline: future && awaiting,
    cancel: future && booking.status === 'confirmed',
    complete: now >= end && booking.status === 'confirmed',
  };
}

export function numericInput(value: string): number {
  const normalized = value.trim().replace(/[٠-٩]/g, char => String(char.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, char => String(char.charCodeAt(0) - 0x6f0)).replace(/[٫,]/g, '.');
  return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? Number(normalized) : NaN;
}
