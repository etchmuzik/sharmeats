import Image from 'next/image';
import Link from 'next/link';
import { Icon } from './Icon';
import { SignOutButton } from './SignOutButton';

export function MerchantBrand() {
  return (
    <div className="merchant-brand">
      <Image src="/merchant/wordmark.svg" alt="Sharm Eats" width={138} height={31} unoptimized />
      <span>Merchant</span>
    </div>
  );
}

export function MerchantShell({ name, role, page, children, action }: {
  name: string;
  role: string;
  page: 'orders' | 'menu';
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="merchant-workspace">
      <a className="merchant-skip" href="#workspace">Skip to workspace</a>
      <header className="merchant-mast">
        <div className="merchant-wrap merchant-mast-inner">
          <MerchantBrand />
          <nav aria-label="Merchant navigation" className="merchant-nav">
            <Link href="/" aria-current={page === 'orders' ? 'page' : undefined}>
              <Icon name="board" /> Order board
            </Link>
            <Link href="/menu" aria-current={page === 'menu' ? 'page' : undefined}>
              <Icon name="menu" /> Menu
            </Link>
          </nav>
          <SignOutButton />
        </div>
      </header>
      <main id="workspace" className="merchant-wrap">
        <div className="merchant-identity">
          <div className="merchant-account">
            <span className="merchant-store"><Icon name="store" size={20} /></span>
            <span><strong dir="auto">{name}</strong><small>{role}</small></span>
          </div>
          {action}
        </div>
        {children}
      </main>
    </div>
  );
}

export function MerchantAuth({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="merchant-auth">
      <div className="merchant-auth-inner">
        <div className="merchant-auth-content">
          <div className="merchant-auth-brand"><MerchantBrand /></div>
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
  return (
    <div className="merchant-workspace">
      <header className="merchant-mast">
        <div className="merchant-wrap merchant-mast-inner"><MerchantBrand />{signOut && <SignOutButton />}</div>
      </header>
      <main className="merchant-application">{children}</main>
    </div>
  );
}
