'use client';

import type { MerchantContext } from '@/lib/types';
import Image from 'next/image';
import Link from 'next/link';
import { Icon } from './Icon';
import { LanguageSwitch, useMerchantLanguage } from './MerchantLanguage';
import { SignOutButton } from './SignOutButton';

export function MerchantBrand() {
  const { text } = useMerchantLanguage();
  return (
    <div className="merchant-brand">
      <Image src="/merchant/wordmark.svg" alt="Sharm Eats" width={138} height={31} unoptimized />
      <span>{text('Merchant', 'المطعم')}</span>
    </div>
  );
}

export function MerchantShell({ name, role, page, children, action, brands, selected, onSelect, hasApplications }: {
  brands?: MerchantContext[];
  hasApplications?: boolean;
  selected?: string;
  onSelect?: (id: string) => void;
  name: string;
  role: string;
  page: 'orders' | 'menu';
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  const { text, language, direction } = useMerchantLanguage();
  const branchQuery = selected && (hasApplications || (brands?.length ?? 0) > 1)
    ? '?brand=' + encodeURIComponent(selected) : '';
  const roles: Record<string, string> = {
    Owner: text('Owner', 'مالك'), Manager: text('Manager', 'مدير'), Staff: text('Staff', 'فريق العمل'),
  };
  return (
    <div className="merchant-workspace" dir={direction} lang={language}>
      <a className="merchant-skip" href="#workspace">{text('Skip to workspace', 'انتقل إلى مساحة العمل')}</a>
      <header className="merchant-mast">
        <div className="merchant-wrap merchant-mast-inner">
          <MerchantBrand />
          <nav lang={language} dir={direction} aria-label={text("Merchant navigation", "تنقل المطعم")} className="merchant-nav">
            <Link href={'/' + branchQuery} aria-current={page === 'orders' ? 'page' : undefined}>
              <Icon name="board" /> {text("Order board", "لوحة الطلبات")}
            </Link>
            <Link href={'/menu' + branchQuery} aria-current={page === 'menu' ? 'page' : undefined}>
              <Icon name="menu" /> {text("Menu", "القائمة")}
            </Link>
          </nav>
          <LanguageSwitch />
          <SignOutButton />
        </div>
      </header>
      <main id="workspace" className="merchant-wrap">
        <div className="merchant-identity">
          <div className="merchant-account">
            <span className="merchant-store"><Icon name="store" size={20} /></span>
            <span>{brands && brands.length > 1 && onSelect ?
              <label><small>{text('Manage restaurant','إدارة المطعم')}</small><select aria-label={text('Manage restaurant', 'إدارة المطعم')} className="brand-select"
                value={selected} onChange={event => onSelect(event.target.value)}>
                {brands.map(brand => <option key={brand.restaurantId} value={brand.restaurantId}>{brand.restaurantName}</option>)}
              </select></label> : <strong dir="auto">{name}</strong>}<small dir="auto">{Object.hasOwn(roles, role) ? roles[role] : role}</small></span>
          </div>
          {action}
        </div>
        {children}
      </main>
    </div>
  );
}

export function MerchantAuth({ title, children }: { title: string; children: React.ReactNode }) {
  const { language, direction } = useMerchantLanguage();
  return (
    <main className="merchant-auth" dir={direction} lang={language}>
      <div className="merchant-auth-inner">
        <div className="merchant-auth-content">
          <div className="merchant-auth-brand flex items-center justify-between gap-3"><MerchantBrand /><LanguageSwitch /></div>
          <div className="merchant-auth-form">
            <h1>{title}</h1>
            {children}
          </div>
        </div>
        <div className="merchant-auth-photo" aria-hidden="true"><span lang="ar" dir="rtl">شرم الشيخ</span><strong>Sharm el-Sheikh</strong></div>
      </div>
    </main>
  );
}

export function MerchantApplication({ children, signOut = false }: { children: React.ReactNode; signOut?: boolean }) {
  const { language, direction } = useMerchantLanguage();
  return (
    <div className="merchant-workspace" lang={language} dir={direction}>
      <header className="merchant-mast">
        <div className="merchant-wrap merchant-mast-inner"><MerchantBrand /><LanguageSwitch />{signOut && <SignOutButton />}</div>
      </header>
      <main className="merchant-application">{children}</main>
    </div>
  );
}
