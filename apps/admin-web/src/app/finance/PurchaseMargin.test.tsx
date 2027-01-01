// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PurchaseMargin, purchaseReport } from './PurchaseMargin';

afterEach(cleanup);

const report = {
  completed_orders: 2, food_sales_egp: 200, receipt_cost_egp: 201.16,
  food_margin_egp: -1.16, customer_paid_egp: 230, driver_earnings_egp: 50,
  tax_egp: 0, contribution_egp: -21.16, review_orders: 1, review_cost_egp: 92.5,
};

it('shows actual losses, including discounts and driver costs, separate from receipts on hold', () => {
  render(<PurchaseMargin report={purchaseReport([report])} />);
  expect(screen.getByText('-1.16 EGP')).toBeTruthy();
  expect(screen.getByText('-21.16 EGP')).toBeTruthy();
  expect(screen.getByText(/Recorded costs of 92.50 EGP/)).toBeTruthy();
});

it('shows a review-only period without implying completed sales', () => {
  render(<PurchaseMargin report={{ ...report, completed_orders: 0 }} />);
  expect(screen.getByText(/Orders awaiting review/)).toBeTruthy();
  expect(screen.queryByText('Store receipts')).toBeNull();
});

it('rejects missing or malformed totals', () => {
  expect(purchaseReport([])).toBeNull();
  expect(purchaseReport([report, report])).toBeNull();
  expect(purchaseReport([{ ...report, contribution_egp: null }])).toBeNull();
  render(<PurchaseMargin report={null} />);
  expect(screen.getByRole('alert')).toBeTruthy();
});
