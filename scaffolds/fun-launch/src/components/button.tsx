import type { ButtonHTMLAttributes } from 'react';

const VARIANTS = {
  primary: 'bg-signal text-on-signal hover:brightness-95',
  outline: 'border border-line hover:border-ink',
};

const SIZES = {
  sm: 'h-9 px-3',
  lg: 'h-12 px-5 text-base',
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
}

export const buttonClass = (variant: keyof typeof VARIANTS, size: keyof typeof SIZES) =>
  `inline-flex items-center justify-center gap-2 rounded-mark font-semibold whitespace-nowrap disabled:bg-raised disabled:text-muted ${VARIANTS[variant]} ${SIZES[size]}`;

export function Button({
  variant = 'primary',
  size = 'sm',
  type = 'button',
  className = '',
  ...props
}: Props) {
  return <button type={type} className={`${buttonClass(variant, size)} ${className}`} {...props} />;
}
