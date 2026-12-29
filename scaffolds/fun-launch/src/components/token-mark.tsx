'use client';

import { useState } from 'react';

interface Props {
  symbol: string;
  icon?: string;
  className?: string;
}

/** The icon of a token, or the first letter of its ticker when it has none or it does not load. */
export function TokenMark({ symbol, icon, className = 'size-9' }: Props) {
  const [failedIcon, setFailedIcon] = useState<string>();
  const box = `${className} shrink-0 rounded-mark bg-raised`;
  if (!icon || icon === failedIcon) {
    return (
      <span aria-hidden className={`${box} grid place-items-center font-bold text-muted`}>
        {[...symbol][0]?.toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={icon}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailedIcon(icon)}
      className={`${box} object-cover`}
    />
  );
}
