import * as Dialog from '@radix-ui/react-dialog';
import { Keyboard, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  canonicalKeyFromEvent,
  displayLabelForKey,
  modifierSideHint,
  sortChordKeys,
} from '@/lib/utils/keyCodes';
import { cn } from '@/lib/utils/cn';

/** Capture the peak set in one press so the user can release before saving. */
export function ChordPicker({
  open,
  title,
  description,
  initialKeys,
  onSave,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  initialKeys: string[];
  onSave: (keys: string[]) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [chord, setChord] = useState({ held: [] as string[], peak: initialKeys, unsupported: '' });
  const captureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setChord({ held: [], peak: initialKeys, unsupported: '' });
    const pendingShift = new Set<string>();
    let unsupportedKey = false;

    function capture(keys: string[]) {
      setChord((current) => {
        const held = sortChordKeys(new Set([...current.held, ...keys]));
        // A fresh sequence can replace a longer saved chord.
        const peak = !current.held.length || held.length >= current.peak.length ? held : current.peak;
        return { held, peak, unsupported: '' };
      });
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.target !== captureRef.current) return;
      if (event.key === 'Escape' || event.key === 'Tab') {
        pendingShift.clear();
        return;
      }

      event.preventDefault();
      if (event.repeat) return;
      const key = canonicalKeyFromEvent(event);
      if (!key) {
        unsupportedKey = true;
        setChord((current) => ({ ...current, unsupported: event.code || event.key || 'unknown' }));
        return;
      }
      event.stopPropagation();
      unsupportedKey = false;
      // Wait until Shift is released or paired with a shortcut key. Shift+Tab moves focus.
      if (key === 'ShiftLeft' || key === 'ShiftRight') {
        pendingShift.add(key);
        return;
      }
      capture([...pendingShift, key]);
      pendingShift.clear();
    }

    function onKeyUp(event: KeyboardEvent) {
      if (event.key === 'Escape' || event.key === 'Tab') return;
      const key = canonicalKeyFromEvent(event);
      if (!key) return;
      if (event.target === captureRef.current) {
        event.preventDefault();
        if (unsupportedKey) {
          pendingShift.delete(key);
        } else if (pendingShift.size) {
          capture([...pendingShift]);
          pendingShift.clear();
        }
      }
      setChord((current) => current.held.includes(key)
        ? { ...current, held: current.held.filter((held) => held !== key) }
        : current);
    }

    const clearPendingShift = () => pendingShift.clear();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', clearPendingShift, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', clearPendingShift, true);
    };
  }, [open, initialKeys]);

  const { held, peak, unsupported } = chord;
  const displayKeys = held.length ? held : peak;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content
          onOpenAutoFocus={(event) => {
            if (!captureRef.current) return;
            event.preventDefault();
            captureRef.current.focus();
          }}
          className={cn(
            'fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 sm:max-w-md sm:rounded-lg',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]',
            'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%]',
          )}
        >
          <div className="flex flex-col space-y-1.5 text-center sm:text-left">
            <Dialog.Title className="text-lg font-semibold leading-none tracking-tight">{title}</Dialog.Title>
            <Dialog.Description className="text-sm text-muted-foreground">{description}</Dialog.Description>
          </div>

          {/* biome-ignore lint/a11y/useSemanticElements: Shortcut input records key codes and displays them as individual keycaps. */}
          <div
            ref={captureRef}
            role="textbox"
            aria-label={t('captures.chord.pressShortcut')}
            tabIndex={0}
            className="rounded-lg border border-border bg-muted/30 p-6 outline-none focus:ring-2 focus:ring-accent"
          >
            <div className="flex flex-col items-center gap-3">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Keyboard className="h-3.5 w-3.5" />
                {held.length > 0 ? t('captures.chord.capturing') : t('captures.chord.pressShortcut')}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-1.5 min-h-[2.5rem]">
                {displayKeys.length === 0 ? (
                  <span className="text-sm text-muted-foreground italic">
                    {t('captures.chord.noKeys')}
                  </span>
                ) : (
                  displayKeys.map((k) => <ChordKey key={k} name={k} />)
                )}
              </div>
              {unsupported ? (
                <p className="text-xs text-destructive">
                  {t('captures.chord.unsupported', { key: unsupported })}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2">
            <Button variant="outline" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => onSave(peak)} disabled={!peak.length || !!unsupported}>
              {t('common.save')}
            </Button>
          </div>
          <Dialog.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground">
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ChordKey({ name }: { name: string }) {
  const side = modifierSideHint(name);
  return (
    <span
      className={cn(
        'relative inline-flex items-center justify-center h-8 min-w-[2rem] px-2',
        'rounded-md border border-border bg-background font-mono text-sm font-medium',
        'shadow-sm text-foreground',
      )}
    >
      {displayLabelForKey(name)}
      {side ? (
        <span className="absolute -top-1 -right-1 h-3.5 min-w-[0.875rem] px-0.5 rounded-sm bg-accent text-[8px] font-bold leading-none flex items-center justify-center text-accent-foreground">
          {side}
        </span>
      ) : null}
    </span>
  );
}
