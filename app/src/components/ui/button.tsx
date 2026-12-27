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
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm',
        'font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2',
        'focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
        '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        variant === 'outline'
          ? 'border border-input bg-background hover:bg-accent hover:border-accent hover:text-accent-foreground'
          : 'bg-accent text-accent-foreground hover:bg-accent/90',
        size === 'sm' ? 'h-9 px-3' : 'h-10 px-4 py-2',
        className,
      )}
      {...props}
    />
  );
}
