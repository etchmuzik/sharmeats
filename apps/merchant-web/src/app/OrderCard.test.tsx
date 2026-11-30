import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { MerchantOrder } from '@/lib/types';
import { MerchantLanguageProvider, LanguageSwitch } from './MerchantLanguage';
import { OrderCard } from './OrderCard';

const ticket: MerchantOrder = {
  id: 'r1', short_code: 'SE-12', restaurant_id: 'm1', status: 'placed',
  payment_method: 'cash_on_delivery', payment_status: 'pending', fulfillment_type: 'platform',
  total_egp: 245, subtotal_egp: 220, delivery_fee_egp: 25, scheduled_for: null,
  placed_at: '2026-11-29T18:00:00Z', eta_at: '2026-11-29T18:25:00Z',
  address_snapshot: { kind: 'hotel', hotel_name: 'Coral Hotel', room_number: '418', handoff: 'reception' },
  kitchen_notes: 'Ring once', aggregate_allergens: ['sesame'],
  items: [{ name: 'Burger', quantity: 2, basePriceEgp: 100, lineTotalEgp: 220, notes: 'بدون بصل',
    modifierChoices: [
      { modifierName: 'Size', optionName: 'Large' },
      { modifierName: 'Extras', optionName: 'Cheese', priceDeltaEgp: 10 }, { optionName: 'Legacy option' },
    ],
  }],
};

it('renders an actual placement snapshot, its kitchen notes, allergen briefing and hotel handoff', () => {
  const onAccept = vi.fn();
  render(<MerchantLanguageProvider><LanguageSwitch /><OrderCard order={ticket} onAccept={onAccept} /></MerchantLanguageProvider>);
  expect(screen.getByText('Size: Large')).toBeInTheDocument();
  expect(screen.getByText('Extras: Cheese')).toBeInTheDocument();
  expect(screen.getByText('Legacy option')).toBeInTheDocument();
  expect(screen.getByText('“بدون بصل”')).toBeInTheDocument();
  expect(screen.getByText('Ring once')).toBeInTheDocument();
  expect(screen.getByText('Allergy alert · Sesame')).toBeInTheDocument();
  expect(screen.getByText('Coral Hotel · Room 418 · Reception')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('article', { name: 'طلب SE-12' })).toHaveAttribute('dir', 'rtl');
  expect(screen.getByText('تنبيه حساسية · سمسم')).toBeInTheDocument();
  expect(screen.getByText('Coral Hotel · الغرفة 418 · الاستقبال')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'قبول' }));
  expect(onAccept).toHaveBeenCalledOnce();
});

it('requires a separate confirmation of the actual cash held before self-delivery settlement', () => {
  const collect = vi.fn();
  render(<OrderCard order={{ ...ticket, fulfillment_type: 'self_delivery', status: 'delivered' }} onCollect={collect} />);
  fireEvent.click(screen.getByRole('button', { name: 'Record cash collection' }));
  expect(screen.getByText('Have you received EGP 245 for this delivery?')).toBeInTheDocument();
  expect(collect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(collect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Record cash collection' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, cash received' }));
  expect(collect).toHaveBeenCalledOnce();
});

it('shows the Cairo service date as well as the scheduled time across midnight', () => {
  localStorage.setItem('sharmeats.merchant.language', 'en');
  const at = '2026-11-30T22:30:00Z';
  const { container } = render(<MerchantLanguageProvider><LanguageSwitch />
    <OrderCard order={{ ...ticket, scheduled_for: at }} /></MerchantLanguageProvider>);
  const serviceTime = container.querySelector('time[datetime="' + at + '"]');
  expect(serviceTime?.textContent).toMatch(/Tue.*1 Dec.*00:30.*Cairo time/);
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(serviceTime?.textContent).toContain('ديسمبر');
  expect(serviceTime?.textContent).toContain('بتوقيت القاهرة');
});
