import { AlertCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils/cn';

type PillState = 'starting' | 'recording' | 'transcribing' | 'completed' | 'rest' | 'error';

function PillAudioBars({ mode }: { mode: 'generating' | 'playing' | 'idle' }) {
  return (
    <div className="flex items-center gap-[2px] h-5 shrink-0">
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={`${mode}-${i}`}
          className={cn('pill-bar w-[3px] rounded-full', `pill-bar-${mode}`, mode === 'idle' ? 'bg-accent/30' : 'bg-accent')}
          style={{ animationDelay: `${i * (mode === 'generating' ? 0.08 : 0.15)}s` }}
        />
      ))}
    </div>
  );
}

function Elapsed({ startedAt, elapsedMs }: { startedAt?: number; elapsedMs?: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const start = startedAt;
    let timer: number;
    function tick() {
      const elapsed = Math.max(0, Date.now() - start);
      setSeconds(Math.floor(elapsed / 1000));
      timer = window.setTimeout(tick, 1000 - elapsed % 1000);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [startedAt]);

  const total = elapsedMs === undefined ? seconds : Math.floor(elapsedMs / 1000);
  return (
    <span className="text-xs tabular-nums text-accent/70 font-medium shrink-0 -ml-1">
      {Math.floor(total / 60)}:{String(total % 60).padStart(2, '0')}
    </span>
  );
}

export function CapturePill({
  state,
  startedAt,
  elapsedMs,
  onStop,
  errorMessage,
  onDismiss,
}: {
  state: PillState;
  startedAt?: number;
  elapsedMs?: number;
  onStop?: () => void;
  errorMessage?: string | null;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();

  if (state === 'error') {
    return (
      <ErrorPill
        message={errorMessage ?? t('captures.pill.errorFallback')}
        onDismiss={onDismiss}
      />
    );
  }

  const visible = state !== 'rest';
  const labelText = t(`captures.pill.${state === 'rest' ? 'recording' : state}`);
  const barMode = state === 'recording' ? 'playing' : state === 'transcribing' ? 'generating' : 'idle';

  const dot = (
    <span className="relative flex h-2 w-2 shrink-0">
      {state === 'recording' && (
        <span className="absolute inset-0 rounded-full bg-accent animate-ping opacity-70" />
      )}
      <span className="relative rounded-full h-2 w-2 bg-accent" />
    </span>
  );

  const stopButton =
    onStop && state === 'recording' ? (
      <button
        type="button"
        onClick={onStop}
        aria-label={t('captures.pill.stopAria')}
        className="relative flex h-2 w-2 shrink-0 items-center justify-center rounded-full focus:outline-none focus:ring-2 focus:ring-accent/50"
      >
        {dot}
      </button>
    ) : (
      dot
    );

  // Completed gets an inset accent stroke (via box-shadow, not Tailwind's
  // ring — ring utility doesn't compose with arbitrary shadow-[…]) to mark
  // the success moment without changing the pill's dimensions.
  const completedStroke =
    state === 'completed' ? 'shadow-[inset_0_0_0_2px_hsl(var(--accent)/0.6)]' : null;

  return (
    <div
      className={cn(
        'inline-flex items-center gap-3 px-4 h-10 rounded-full text-accent',
        'bg-white/80 ring-1 ring-black/5 shadow-lg backdrop-blur-xl',
        'dark:bg-black/55 dark:ring-0 dark:shadow-none dark:backdrop-blur-md',
        completedStroke,
        'transition-opacity duration-300 ease-out',
        visible ? 'opacity-100' : 'opacity-0 pointer-events-none',
      )}
    >
      {stopButton}
      <span className="text-sm font-medium shrink-0" style={{ minWidth: '104px' }}>
        {labelText}
      </span>
      <PillAudioBars mode={barMode} />
      <Elapsed key={state === 'starting' ? 'starting' : 'active'} startedAt={startedAt} elapsedMs={elapsedMs} />
    </div>
  );
}

function ErrorPill({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(message);
    } finally {
      onDismiss?.();
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick().catch(() => {})}
      title={t('captures.pill.errorCopyTooltip')}
      className={cn(
        'inline-flex items-center gap-2.5 px-4 h-10 rounded-full',
        'bg-white/85 ring-1 ring-destructive/25 shadow-lg backdrop-blur-xl text-red-600 hover:bg-white',
        'dark:bg-black/65 dark:ring-0 dark:shadow-none dark:backdrop-blur-md dark:text-red-300 dark:hover:bg-black/80',
        'max-w-[380px] transition-colors',
        'focus:outline-none focus:ring-2 focus:ring-red-400/50',
      )}
    >
      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
      <span className="text-sm font-medium truncate">{message}</span>
    </button>
  );
}
