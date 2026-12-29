import type { LaunchConfig } from '@/lib/market';
import { describeTerms } from '@/lib/terms';

export function Terms({ launch }: { launch: LaunchConfig }) {
  return (
    <div className="border-t border-line pt-4">
      <h2 className="font-semibold">Launch terms</h2>
      <dl className="mt-3 space-y-2">
        {describeTerms(launch).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-6">
            <dt className="text-muted">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
