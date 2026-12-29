'use client';

import { useConnect, useDisconnect } from '@solana/kit-plugin-wallet/react';
import { useClient } from '@solana/react';
import { useId, useRef, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { AppClient } from '@/lib/client';
import { shortAddress } from '@/lib/format';
import { useWallet } from '@/lib/use-wallet';
import { Button } from './button';

export function WalletButton() {
  const { isReady, wallet } = useWallet();
  const { dispatch: disconnect } = useDisconnect(useClient<AppClient>());

  if (!isReady) {
    return <div className="h-9 w-32 bg-raised" />;
  }
  if (!wallet) {
    return <ConnectWallet>Connect wallet</ConnectWallet>;
  }
  return (
    <Button
      variant="outline"
      onClick={() => disconnect()}
      title="Disconnect"
      aria-label={`Disconnect wallet ${shortAddress(wallet.account.address)}`}
    >
      <img src={wallet.wallet.icon} alt="" className="size-4" />
      {shortAddress(wallet.account.address)}
    </Button>
  );
}

interface Props {
  children: ReactNode;
  size?: 'sm' | 'lg';
  className?: string;
}

/** Opens the list of installed wallets. */
export function ConnectWallet({ children, ...button }: Props) {
  const { wallets } = useWallet();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { dispatchAsync: connect } = useConnect(useClient<AppClient>());

  const select = async (wallet: (typeof wallets)[number]) => {
    dialog.current?.close();
    try {
      await connect(wallet);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        toast.error(`${wallet.name} did not connect`);
      }
    }
  };

  return (
    <>
      <Button onClick={() => dialog.current?.showModal()} {...button}>
        {children}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClick={({ target }) => target === dialog.current && dialog.current?.close()}
        className="m-auto w-80 rounded-mark border border-line bg-paper text-ink backdrop:bg-black/60"
      >
        <div className="p-5">
          <h2 id={titleId} className="text-display text-lg">
            Connect a wallet
          </h2>
          {wallets.length === 0 && (
            <p className="mt-3 text-muted">
              No Solana wallet found in this browser. Install one, then reload the page.
            </p>
          )}
          <ul className="mt-3 divide-y divide-line">
            {wallets.map((wallet) => (
              <li key={wallet.name}>
                <button
                  type="button"
                  onClick={() => select(wallet)}
                  className="flex h-12 w-full items-center gap-3 text-left font-semibold hover:underline"
                >
                  <img src={wallet.icon} alt="" className="size-6" />
                  {wallet.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </dialog>
    </>
  );
}
