'use client';

import { Icon } from './Icon';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export function SignOutButton() {
  const router = useRouter();
  const supabase = createSupabaseBrowserClient();
  return (
    <button
      onClick={async () => {
        await supabase.auth.signOut();
        router.replace('/login');
        router.refresh();
      }}
      className="merchant-signout"
    >
      <Icon name="exit" /> Sign out
    </button>
  );
}
