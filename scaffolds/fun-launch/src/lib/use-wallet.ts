import { useConnectedWallet, useIsWalletReady, useWallets } from '@solana/kit-plugin-wallet/react';
import { useClient } from '@solana/react';
import { useSyncExternalStore } from 'react';
import type { AppClient } from './client';

const subscribeNever = () => () => {};

/**
 * The installed wallets and the connected one. Wallets can register and reconnect before React
 * hydrates the page, so they count as not ready until then: the first render has to match the HTML
 * of the server.
 */
export function useWallet() {
  const client = useClient<AppClient>();
  const isHydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false
  );
  const isReady = useIsWalletReady(client) && isHydrated;
  const installed = useWallets(client);
  const connected = useConnectedWallet(client);
  return { isReady, wallets: isReady ? installed : [], wallet: isReady ? connected : null };
}
