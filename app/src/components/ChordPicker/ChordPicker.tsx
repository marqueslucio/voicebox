import * as Dialog from '@radix-ui/react-dialog';
import { type RefObject, useEffect, useRef, useState } from 'react';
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
  triggerRef,
  initialKeys,
  onSave,
  onCancel,
}: {
  open: boolean;
  title: string;
  /** Gets focus back when the dialog closes. */
  triggerRef: RefObject<HTMLButtonElement>;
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          onOpenAutoFocus={(event) => {
            if (!captureRef.current) return;
            event.preventDefault();
            captureRef.current.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 grid max-h-[calc(100vh-1.5rem)] w-[calc(100%-1.5rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 gap-3 overflow-y-auto rounded-lg border bg-background p-4 text-[13px] shadow-lg"
        >
          <Dialog.Title className="font-semibold">{title}</Dialog.Title>

          {/* biome-ignore lint/a11y/useSemanticElements: Shortcut input records key codes and displays them as individual keycaps. */}
          <div
            ref={captureRef}
            role="textbox"
            aria-label={t('captures.chord.pressShortcut')}
            tabIndex={0}
            className="rounded-md bg-muted p-3 outline-none focus:ring-2 focus:ring-ring"
          >
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="text-xs text-muted-foreground">
                {held.length > 0 ? t('captures.chord.capturing') : t('captures.chord.pressShortcut')}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-1.5 min-h-[2.5rem]">
                {displayKeys.length === 0 ? (
                  <span className="text-muted-foreground">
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

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => onSave(peak)} disabled={!peak.length || !!unsupported}>
              {t('common.save')}
            </Button>
          </div>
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
        'rounded-md border border-border bg-background text-[13px] font-medium',
      )}
    >
      {displayLabelForKey(name)}
      {side ? (
        <span className="absolute -top-1 -right-1 h-3.5 min-w-[0.875rem] px-0.5 rounded-sm bg-foreground text-[9px] font-medium leading-none flex items-center justify-center text-background">
          {side}
        </span>
      ) : null}
    </span>
  );
}
