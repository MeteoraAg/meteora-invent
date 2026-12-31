import { isAddress } from '@solana/kit';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { TokenPage } from '@/components/token-page';
import { fetchListing } from '@/lib/market-data';

type Props = PageProps<'/token/[mint]'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { mint } = await params;
  const listing = isAddress(mint) ? await fetchListing(mint).catch(() => null) : null;
  if (!listing) {
    return { title: 'Token' };
  }
  const { name, symbol, icon } = listing.baseAsset;
  const title = `${name} (${symbol})`;
  return { title, openGraph: { title, images: icon ? [icon] : [] } };
}

export default async function Page({ params }: Props) {
  const { mint } = await params;
  if (!isAddress(mint)) {
    notFound();
  }
  return <TokenPage mint={mint} />;
}
