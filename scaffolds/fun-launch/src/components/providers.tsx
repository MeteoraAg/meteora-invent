'use client';

import { ClientProvider } from '@solana/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Toaster } from 'sonner';
import { client } from '@/lib/client';

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1 } } })
  );
  return (
    <ClientProvider client={client}>
      <QueryClientProvider client={queryClient}>
        {children}
        <Toaster theme="system" position="bottom-right" />
      </QueryClientProvider>
    </ClientProvider>
  );
}
