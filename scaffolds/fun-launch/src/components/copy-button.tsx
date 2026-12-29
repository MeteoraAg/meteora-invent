'use client';

import type { ReactNode } from 'react';
import { toast } from 'sonner';

export function CopyButton({ value, children }: { value: string; children: ReactNode }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy');
    }
  };
  return (
    <button type="button" onClick={copy} title="Copy" className="hover:text-ink hover:underline">
      {children}
    </button>
  );
}
