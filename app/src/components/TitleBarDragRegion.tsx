import type { ReactNode } from 'react';

/** Title bar of the overlay window. Its left padding clears the native traffic lights. */
export function TitleBarDragRegion({ children }: { children?: ReactNode }) {
  return (
    <header
      data-tauri-drag-region
      className="flex h-8 shrink-0 select-none items-center gap-1 pl-20 pr-1.5"
    >
      {children}
    </header>
  );
}
