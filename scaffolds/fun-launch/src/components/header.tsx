import Link from 'next/link';
import { SITE_NAME } from '@/lib/site';
import { WalletButton } from './wallet-button';

export function Header() {
  return (
    <header className="border-b border-line">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:gap-8 sm:px-6">
        <Link href="/" className="text-display text-lg whitespace-nowrap">
          {SITE_NAME}
        </Link>
        <Link href="/create" className="font-semibold whitespace-nowrap hover:underline">
          Create<span className="max-sm:hidden"> a token</span>
        </Link>
        <div className="ml-auto">
          <WalletButton />
        </div>
      </div>
    </header>
  );
}
