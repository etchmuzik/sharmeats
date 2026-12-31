'use client';

import { useMerchantLanguage } from './MerchantLanguage';

/**
 * Footer legal links to the live Partner Terms and (restaurant-variant)
 * Privacy Policy on the marketing site. Opens in a new tab with
 * rel="noopener noreferrer". Drop into the login page and dashboard footer.
 * Both documents exist in English only, so the Arabic footer says so.
 */
const LEGAL_BASE = 'https://sharmeats.online';

const LINKS = [
  { label: 'Partner Terms', ar: 'شروط الشركاء', href: `${LEGAL_BASE}/partner-terms` },
  { label: 'Privacy Policy', ar: 'سياسة الخصوصية', href: `${LEGAL_BASE}/privacy-restaurant` },
] as const;

export function LegalLinks({ className = '' }: { className?: string }) {
  const { text, language } = useMerchantLanguage();
  return (
    <div className={`flex items-center justify-center gap-3 text-xs text-ink3 ${className}`}>
      {LINKS.map((link, i) => (
        <span key={link.href} className="flex items-center gap-3">
          {i > 0 && <span aria-hidden>·</span>}
          <a
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium hover:text-accent hover:underline"
          >
            {text(link.label, link.ar)}
          </a>
        </span>
      ))}
      {language === 'ar' && <span>(بالإنجليزية)</span>}
    </div>
  );
}
