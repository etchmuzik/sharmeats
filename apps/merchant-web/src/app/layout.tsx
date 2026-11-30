import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ToastProvider } from './Toast';
import { MerchantLanguageProvider } from './MerchantLanguage';
import { SentryInit } from './SentryInit';

export const metadata: Metadata = {
  title: 'Sharm Eats — Merchant',
  description: 'Receive and manage your Sharm Eats orders.',
};

export const viewport: Viewport = {
  themeColor: '#31241e',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SentryInit />
        <MerchantLanguageProvider><ToastProvider>{children}</ToastProvider></MerchantLanguageProvider>
      </body>
    </html>
  );
}
