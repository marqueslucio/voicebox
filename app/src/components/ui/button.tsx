import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

export function Button({
  variant = 'default',
  size = 'default',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'outline';
  size?: 'default' | 'sm';
}) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-[13px]',
        'font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2',
        'focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
        '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        variant === 'outline'
          ? 'border border-border hover:bg-muted'
          : 'bg-foreground text-background hover:bg-foreground/85',
        size === 'sm' ? 'h-7 px-2.5' : 'h-8 px-3.5',
        className,
      )}
      {...props}
    />
  );
}
