import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'quiet';

const VARIANTS: Readonly<Record<Variant, string>> = {
  primary: 'bg-ink text-white hover:bg-ink/90 disabled:bg-ink/50',
  secondary:
    'border border-rule-strong bg-white text-ink hover:bg-subtle disabled:text-muted disabled:hover:bg-white',
  quiet: 'text-ink underline-offset-2 hover:underline disabled:text-muted',
};

/** Buttons: one shape, three weights. Forwards refs so Radix triggers can use it. */
export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }
>(function Button({ variant = 'primary', size = 'md', className = '', type, ...props }, ref) {
  const sizing = variant === 'quiet' ? 'px-1 py-0.5' : size === 'sm' ? 'h-7 px-2.5' : 'h-8 px-3';
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={`inline-flex items-center justify-center gap-1.5 rounded text-sm font-medium whitespace-nowrap disabled:cursor-not-allowed ${sizing} ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
});

/** A message panel for loading, empty and error states. */
export function Notice({
  tone = 'neutral',
  title,
  children,
  action,
}: {
  tone?: 'neutral' | 'error';
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-lg border px-5 py-6 ${tone === 'error' ? 'border-failed-stripe/40 bg-failed-tint' : 'border-rule bg-white'}`}
    >
      <p className={`font-medium ${tone === 'error' ? 'text-failed' : 'text-ink'}`}>{title}</p>
      {children === undefined ? null : <div className="mt-1 text-muted">{children}</div>}
      {action === undefined ? null : <div className="mt-4">{action}</div>}
    </div>
  );
}
