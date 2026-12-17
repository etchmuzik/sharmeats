import type { ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';

export default function DocumentHeader({
  children,
  tracking = false,
}: {
  children: ReactNode;
  tracking?: boolean;
}) {
  return (
    <header className="document-header">
      <div className="document-nav">
        <Link href="/" className="document-logo">
          <Image src="/story-art/wordmark-green-cream.png" alt="Sharm Eats"
            width={600} height={135} priority unoptimized />
        </Link>
        {!tracking && <Link href="/" className="document-home">← Home</Link>}
      </div>
      <div className="document-title">{children}</div>
    </header>
  );
}
