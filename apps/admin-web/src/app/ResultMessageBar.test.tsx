// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ResultMessageBar } from './ResultMessageBar';

afterEach(cleanup);

it('offers both languages to a known mobile and sends nothing by itself', () => {
  const onClose = vi.fn();
  render(<ResultMessageBar onClose={onClose}
    result={{ who: 'Fixture', phone: '01000000000', message: { kind: 'rider_approved' } }} />);
  for (const name of ['Arabic message', 'English message']) {
    const link = screen.getByRole('link', { name });
    expect(link.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/201000000000\?text=/);
    expect(link.getAttribute('rel')).toContain('noopener');
  }
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('says so when no mobile is saved', () => {
  render(<ResultMessageBar onClose={vi.fn()} result={{ who: 'Fixture', phone: null, message: { kind: 'restaurant_live' } }} />);
  expect(screen.getByText(/No mobile number is saved/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Arabic message' }).getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/);
});
