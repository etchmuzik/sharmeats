import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LegalLinks } from './LegalLinks';
import { LanguageSwitch, MerchantLanguageProvider } from './MerchantLanguage';

it('shows partner terms and restaurant privacy on the merchant onboarding footer in both languages', () => {
  render(<MerchantLanguageProvider><LanguageSwitch /><LegalLinks /></MerchantLanguageProvider>);
  expect(screen.getByRole('link', { name: 'Partner Terms' })).toHaveAttribute('href', 'https://sharmeats.online/partner-terms');
  expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://sharmeats.online/privacy-restaurant');
  expect(screen.queryByText('(بالإنجليزية)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('link', { name: 'شروط الشركاء' })).toHaveAttribute('href', 'https://sharmeats.online/partner-terms');
  expect(screen.getByText('(بالإنجليزية)')).toBeVisible();
});
