import { isAddress, type Address } from '@solana/kit';

export const SITE_NAME = 'Fun Launch';
export const SITE_DESCRIPTION =
  'Launch a token on a bonding curve and trade it from the first block.';

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || 'https://api.mainnet-beta.solana.com';

export const POOL_CONFIG = readPoolConfig(process.env.NEXT_PUBLIC_POOL_CONFIG_KEY);

function readPoolConfig(value: string | undefined): Address | null {
  if (!value) {
    return null;
  }
  if (!isAddress(value)) {
    throw new Error('NEXT_PUBLIC_POOL_CONFIG_KEY is not a Solana address');
  }
  return value;
}
