import { formatPercent } from '@/lib/format';

/** How much of the bonding curve is sold. */
export function CurveMeter({ percent, className = '' }: { percent: number; className?: string }) {
  const filled = Math.min(100, percent);
  return (
    <div
      role="meter"
      aria-label="Bonding curve"
      aria-valuenow={filled}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={formatPercent(filled)}
      className={`meter h-2.5 text-line ${className}`}
    >
      <div className="meter h-full text-meter" style={{ width: `round(down, ${filled}%, 4px)` }} />
    </div>
  );
}
