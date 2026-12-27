import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Check, ChevronLeft, Copy, History, Mic, Settings2, Square, X } from 'lucide-react';
import { type Dispatch, type ReactNode, type SetStateAction, useEffect, useRef, useState } from 'react';
import { PermissionNotice } from '@/components/PermissionNotice';
import { ChordPicker } from '@/components/ChordPicker/ChordPicker';
import { TitleBarDragRegion } from '@/components/TitleBarDragRegion';
import { apiClient } from '@/lib/api/client';
import type { CaptureSettings, CaptureSettingsUpdate, ModelStatus, STTModel } from '@/lib/api/types';
import { parseRetention } from '@/lib/retention';
import { COHERE_NANO_EXTRA_LANGUAGES, getSTTLanguage, isSTTLanguageSupported, STT_MODEL_NAMES } from '@/lib/constants/stt';
import { useCaptureRecordingSession } from '@/lib/hooks/useCaptureRecordingSession';
import { useDictationReadiness } from '@/lib/hooks/useDictationReadiness';
import { useChordSync } from '@/lib/hooks/useChordSync';
import { useCaptureSettings } from '@/lib/hooks/useSettings';
import { chordLabel, DEFAULT_CHORDS } from '@/lib/utils/keyCodes';

const button =
  'inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-50';
const iconButton =
  'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 aria-[current=page]:text-foreground';
const row = 'flex min-h-10 items-center justify-between gap-3 py-1.5';
const field = 'min-w-0 rounded-md border border-border bg-background px-2 py-1';
const textLink = 'underline underline-offset-2 hover:text-foreground';
const pages = [
  ['history', 'History', History],
  ['settings', 'Settings', Settings2],
] as const;

export function DictationApp() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<'dictate' | 'history' | 'settings'>('dictate');
  const [historyPage, setHistoryPage] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chord, setChord] = useState<'push' | 'toggle' | null>(null);
  const chordTrigger = useRef<HTMLButtonElement | null>(null);
  const [deleteModel, setDeleteModel] = useState<string | null>(null);
  const { settings, isError: settingsError, saveError, resetSaveError, update, updateAsync } = useCaptureSettings();
  const readiness = useDictationReadiness(settings?.stt_model);
  useChordSync(settings, readiness.canRecord && chord === null, setError);
  const models = useQuery({
    queryKey: ['model-status'],
    queryFn: () => apiClient.getModelStatus(),
    enabled: (query) => page === 'settings' || query.state.data?.models.some((model) => model.downloading) === true,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => query.state.data?.models.some((model) => model.downloading) ? 3000 : false,
  });
  useEffect(() => {
    if (models.data) void queryClient.invalidateQueries({ queryKey: ['capture-readiness'] });
  }, [models.data, queryClient]);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['model-status'] });
    queryClient.invalidateQueries({ queryKey: ['capture-readiness'] });
  };
  const modelAction = useMutation({
    mutationFn: async ({
      name,
      action,
    }: {
      name: string;
      action: 'download' | 'delete' | 'unload';
    }) => {
      if (action === 'download') return apiClient.triggerModelDownload(name);
      if (action === 'unload') return apiClient.unloadModel(name);
      return apiClient.deleteModel(name);
    },
    onSuccess: () => {
      setDeleteModel(null);
      refresh();
    },
    onError: (e) => setError(String(e)),
  });
  const copy = async (text: string, id: string) => {
    try {
      if (!isTauri()) await navigator.clipboard.writeText(text);
      else await invoke('paste_final_text', { text, focus: null, allowAutoPaste: false });
      setCopied(id);
      setError(null);
    } catch (e) {
      setError(`Copy failed: ${String(e)}`);
    }
  };
  const session = useCaptureRecordingSession({
    onCaptureCreated: () => {
      setHistoryPage(0);
      setCopied(null);
    },
    onFinalText: (capture) => { void copy(capture.transcript_raw, capture.id); },
  });
  const { status } = session;
  const recording = status.phase === 'recording';
  const busy = status.phase === 'transcribing' || status.phase === 'stopping';

  useEffect(() => {
    if (!isTauri()) return;
    const subscriptions = [
      listen('capture:created', () => {
        setHistoryPage(0);
        void queryClient.invalidateQueries({ queryKey: ['captures'] });
        void queryClient.invalidateQueries({ queryKey: ['model-status'] });
      }),
      listen<string>('capture:copy-error', ({ payload }) => {
        setError('Copy or paste failed: ' + payload);
      }),
      // Closing only hides the window, so unmount History to drop its transcripts.
      listen('tauri://close-requested', () => {
        setPage((current) => (current === 'history' ? 'dictate' : current));
      }, { target: { kind: 'Window', label: 'main' } }),
    ];
    for (const subscription of subscriptions) void subscription.catch(console.warn);
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => {});
    };
  }, [queryClient]);
  const pushKeys = settings?.chord_push_to_talk_keys ?? DEFAULT_CHORDS.push;
  const toggleKeys = settings?.chord_toggle_to_talk_keys ?? DEFAULT_CHORDS.toggle;
  const sttModel = settings?.stt_model ?? 'turbo';
  const language = settings?.language ?? 'auto';

  const selectedModel = models.data?.models.find((model) => model.model_name === readiness.stt?.model_name);
  const missingModel = selectedModel?.downloaded === false ? selectedModel : undefined;
  const sessionError = status.phase === 'error' ? status.message : null;
  // The dictation page shows session errors below its button.
  const notice = error
    || (saveError && `Could not save settings: ${String(saveError)}`)
    || (page !== 'dictate' && sessionError);

  let hint: ReactNode;
  if (sessionError) hint = <span className="text-destructive">{sessionError}</span>;
  else if (status.phase === 'starting') hint = 'Starting microphone…';
  else if (recording) hint = 'Listening…';
  else if (busy) hint = 'Transcribing…';
  else if (status.phase !== 'hidden') hint = copied ? 'Copied to clipboard' : 'Done';
  else if (settingsError) hint = 'Could not load settings.';
  else if (readiness.isError) hint = 'Could not check the transcription model.';
  else if (readiness.isLoading) hint = 'Checking transcription model…';
  else if (!readiness.stt?.ready) {
    hint = selectedModel?.downloading ? 'Downloading model…' : (
      <button type="button" className={textLink} onClick={() => setPage('settings')}>
        Download a model to begin
      </button>
    );
  } else if (!settings?.hotkey_enabled) hint = 'Click to dictate';
  else if (readiness.canRecord) hint = `Hold ${chordLabel(pushKeys)} to dictate`;
  else {
    hint = (
      <button type="button" className={textLink} onClick={() => setPage('settings')}>
        Allow the global shortcut
      </button>
    );
  }

  function renderModel(model: ModelStatus) {
    const name = model.model_name;
    const confirmingDelete = model.downloaded && deleteModel === name;
    const action = model.downloaded ? 'delete' : 'download';
    const label = confirmingDelete ? 'Confirm delete' : model.downloaded ? 'Delete' : 'Download';
    const unavailable = model.downloaded ? model.loaded && !confirmingDelete : model.downloading;
    return (
      <div key={name} className={`${row} flex-wrap`}>
        <div className="min-w-0">
          <p className="break-words">{model.display_name}</p>
          {model.error && !model.downloading && (
            <p role="alert" className="break-words text-xs text-destructive">{model.error}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {model.downloading
              ? 'Downloading…'
              : model.loaded
                ? 'Loaded'
                : model.downloaded
                  ? 'Downloaded'
                  : model.size_mb == null ? 'Not downloaded' : `${model.size_mb} MB`}
          </p>
        </div>
        <div className="ml-auto flex gap-1.5">
          {model.loaded && (
            <button
              type="button"
              className={button}
              disabled={modelAction.isPending}
              onClick={() => modelAction.mutate({ name, action: 'unload' })}
            >
              Unload
            </button>
          )}
          {confirmingDelete && (
            <button type="button" className={button} onClick={() => setDeleteModel(null)}>Cancel</button>
          )}
          <button
            type="button"
            className={button}
            disabled={modelAction.isPending || unavailable}
            onClick={() => {
              if (model.downloaded && !confirmingDelete) setDeleteModel(name);
              else modelAction.mutate({ name, action });
            }}
          >
            {label}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell flex h-screen flex-col overflow-hidden text-[13px]">
      <TitleBarDragRegion>
        {page !== 'dictate' && (
          <>
            <button
              type="button"
              className={iconButton}
              onClick={() => setPage('dictate')}
              aria-label="Back to dictation"
            >
              <ChevronLeft className="size-4" />
            </button>
            <h1 data-tauri-drag-region className="font-semibold">
              {page === 'history' ? 'History' : 'Settings'}
            </h1>
          </>
        )}
        <div className="ml-auto flex items-center gap-1">
          {page !== 'dictate' && recording && (
            <button
              type="button"
              className="flex h-6 items-center gap-1.5 rounded-md bg-destructive px-2 text-xs font-medium text-background"
              onClick={session.stopRecording}
              aria-label="Stop recording"
            >
              <Square className="size-2.5 fill-current" />
              Stop
            </button>
          )}
          {page !== 'dictate' && (busy || status.phase === 'starting') && (
            <output className="text-xs text-muted-foreground">{hint}</output>
          )}
          <nav className="flex" aria-label="Navigation">
            {pages.map(([target, label, Icon]) => (
              <button
                type="button"
                key={target}
                className={iconButton}
                onClick={() => setPage(target)}
                aria-current={page === target ? 'page' : undefined}
                aria-label={label}
                title={label}
              >
                <Icon className="size-4" />
              </button>
            ))}
          </nav>
        </div>
      </TitleBarDragRegion>
      {notice && (
        <div
          role="alert"
          className="mx-3 mt-1 flex max-h-20 shrink-0 items-start gap-2 overflow-y-auto rounded-md bg-destructive/10 py-1 pl-3 pr-1 text-xs text-destructive"
        >
          <p className="min-w-0 flex-1 whitespace-pre-line break-words py-1.5">{notice}</p>
          <button
            type="button"
            className="sticky top-0 flex size-7 shrink-0 items-center justify-center"
            onClick={() => { setError(null); resetSaveError(); session.dismissError(); }}
            aria-label="Dismiss"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {/* A new key starts each page at the top. */}
      <main key={page === 'history' ? historyPage : page} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {page === 'dictate' && (
          <div className="flex min-h-full flex-col items-center justify-center gap-4 text-center">
            <button
              type="button"
              className={`flex size-16 shrink-0 items-center justify-center rounded-full text-background transition-colors disabled:opacity-30 ${recording ? 'bg-destructive' : 'bg-foreground enabled:hover:bg-foreground/85'}`}
              aria-label={recording ? 'Stop recording' : 'Start recording'}
              disabled={!recording && (busy || status.phase === 'starting' || !readiness.stt?.ready)}
              onClick={session.toggleRecording}
            >
              {recording ? <Square className="size-5 fill-current" /> : <Mic className="size-6" />}
            </button>
            <output className="max-w-full whitespace-pre-line break-words text-muted-foreground">
              {hint}
            </output>
          </div>
        )}
        {page === 'history' && (
          <HistoryPage page={historyPage} setPage={setHistoryPage} copied={copied} copy={copy} />
        )}
        {page === 'settings' && (
          <div className="divide-y divide-border">
            {settingsError && (
              <p role="alert" className="py-2.5 text-destructive">Could not load settings.</p>
            )}
            <label className={row}>
              <span>Model</span>
              <select
                className={field}
                value={sttModel}
                onChange={(e) => {
                  const model = e.target.value as STTModel;
                  update({
                    stt_model: model,
                    language: getSTTLanguage(model, language),
                  });
                }}
              >
                {Array.from(STT_MODEL_NAMES, ([model, label]) => (
                  <option key={model} value={model}>{label}</option>
                ))}
              </select>
            </label>
            {missingModel && renderModel(missingModel)}
            <label className={row}>
              <span>Language</span>
              <select
                className={field}
                value={sttModel === 'cohere-nano' ? getSTTLanguage(sttModel, language) : language}
                onChange={(e) => update({ language: e.target.value })}
              >
                <option value="auto">Automatic</option>
                <option value="de">German</option>
                <option value="en">English</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                {sttModel !== 'cohere-nano' && !['auto', 'de', 'en', 'es', 'fr', 'ja', 'zh', 'hi'].includes(language) && (
                  <option value={language}>{language}</option>
                )}
                {isSTTLanguageSupported(sttModel, 'ja') && <option value="ja">Japanese</option>}
                {isSTTLanguageSupported(sttModel, 'zh') && <option value="zh">Chinese</option>}
                {isSTTLanguageSupported(sttModel, 'hi') && <option value="hi">Hindi</option>}
                {sttModel === 'cohere-nano' && Array.from(COHERE_NANO_EXTRA_LANGUAGES, ([code, label]) => (
                  <option key={code} value={code}>{label}</option>
                ))}
              </select>
            </label>
            <div>
              <label className={row}>
                <span>Global shortcuts</span>
                <input
                  type="checkbox"
                  checked={settings?.hotkey_enabled ?? false}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    if (checked && isTauri()) {
                      void invoke<boolean>('request_input_monitoring_permission')
                        .then(() => queryClient.invalidateQueries({ queryKey: ['system-permission', 'input_monitoring'] }))
                        .catch((err) => setError(String(err)));
                    }
                    update({ hotkey_enabled: checked });
                  }}
                />
              </label>
              {settings?.hotkey_enabled && <PermissionNotice kind="input_monitoring" />}
              {(['push', 'toggle'] as const).map((kind) => (
                <div className={row} key={kind}>
                  <span>{kind === 'push' ? 'Hold' : 'Toggle'}</span>
                  <button
                    type="button"
                    className="min-h-7 min-w-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                    aria-label={`Change ${kind === 'push' ? 'hold' : 'toggle'} shortcut, ${chordLabel(kind === 'push' ? pushKeys : toggleKeys)}`}
                    // The dialog would cover the Stop button, and fallback chords must not be saved.
                    disabled={!settings || recording || status.phase === 'starting'}
                    onClick={(e) => {
                      chordTrigger.current = e.currentTarget;
                      setChord(kind);
                    }}
                  >
                    {chordLabel(kind === 'push' ? pushKeys : toggleKeys)}
                  </button>
                </div>
              ))}
            </div>
            <div>
              <label className={row}>
                <span>Paste into the focused app</span>
                <input
                  type="checkbox"
                  checked={settings?.allow_auto_paste ?? true}
                  onChange={(e) => update({ allow_auto_paste: e.target.checked })}
                />
              </label>
              {(settings?.allow_auto_paste ?? true) && <PermissionNotice kind="accessibility" />}
            </div>
            <details>
              <summary className="cursor-default py-2.5">Manage models</summary>
              {models.isLoading && <output className="block pb-2.5">Loading models…</output>}
              {models.data?.models.filter((model) => model !== missingModel).map(renderModel)}
            </details>
            {models.isError && (
              <p role="alert" className="py-2.5 text-destructive">
                Could not load models. Reopen Settings to retry.
              </p>
            )}
            {settings && <RetentionSettings settings={settings} save={updateAsync} />}
            <p className="pt-2.5 text-xs text-muted-foreground">
              Microphone access: System Settings → Privacy &amp; Security → Microphone
            </p>
          </div>
        )}
      </main>
      <ChordPicker
        open={chord !== null}
        title={chord === 'push' ? 'Hold to dictate' : 'Toggle dictation'}
        triggerRef={chordTrigger}
        initialKeys={chord === 'push' ? pushKeys : toggleKeys}
        onCancel={() => setChord(null)}
        onSave={(keys) => {
          const other = new Set(chord === 'push' ? toggleKeys : pushKeys);
          if (new Set(keys).size === other.size && keys.every((key) => other.has(key))) {
            setError('Choose different shortcuts for hold and toggle dictation.');
            setChord(null);
            return;
          }
          if (chord === 'push') update({ chord_push_to_talk_keys: keys });
          else update({ chord_toggle_to_talk_keys: keys });
          setChord(null);
        }}
      />
    </div>
  );
}

// Mounted only while History is open, so transcripts leave memory with it.
function HistoryPage({
  page,
  setPage,
  copied,
  copy,
}: {
  page: number;
  setPage: Dispatch<SetStateAction<number>>;
  copied: string | null;
  copy: (text: string, id: string) => Promise<void>;
}) {
  const captures = useQuery({
    queryKey: ['captures', page],
    queryFn: ({ signal }) => apiClient.listCaptures(50, page * 50, { signal }),
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 60_000,
  });
  // The server may have deleted cached rows, so show only a fresh, successful response.
  const data = captures.isFetchedAfterMount && !captures.isError ? captures.data : undefined;
  useEffect(() => {
    if (!data) return;
    const lastPage = Math.max(0, Math.ceil(data.total / 50) - 1);
    if (page > lastPage) setPage(lastPage);
  }, [data, page, setPage]);

  return (
    <>
      {captures.isError && (
        <p role="alert" className="py-2 text-destructive">Could not load history.</p>
      )}
      {!data && !captures.isError && <p className="py-2 text-muted-foreground">Loading history…</p>}
      {data?.items.length === 0 && (
        <p className="py-2 text-muted-foreground">No dictations yet.</p>
      )}
      <div className="divide-y divide-border">
        {data?.items.map((capture) => {
          const text = capture.transcript_refined || capture.transcript_raw;
          return (
            <article key={capture.id} className="flex items-start gap-2 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap break-words">
                  {text || 'No transcript'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(capture.created_at) ? capture.created_at : `${capture.created_at}Z`)
                    .toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
              </div>
              <button
                type="button"
                className={iconButton}
                disabled={!text}
                onClick={() => void copy(text, capture.id)}
                aria-label={copied === capture.id ? 'Copied' : 'Copy transcript'}
              >
                {copied === capture.id ? <Check className="size-4" /> : <Copy className="size-4" />}
              </button>
            </article>
          );
        })}
      </div>
      {(data?.total ?? 0) > 50 && (
        <div className="flex items-center justify-between pt-3">
          <button
            type="button"
            className={button}
            disabled={page === 0}
            onClick={() => setPage((n) => n - 1)}
          >
            Newer
          </button>
          <span className="text-xs text-muted-foreground">
            Page {page + 1} of {Math.ceil((data?.total ?? 0) / 50)}
          </span>
          <button
            type="button"
            className={button}
            disabled={(page + 1) * 50 >= (data?.total ?? 0)}
            onClick={() => setPage((n) => n + 1)}
          >
            Older
          </button>
        </div>
      )}
    </>
  );
}

const retentionFields = [
  ['audio_retention_hours', 'Delete audio after (hours)'],
  ['history_retention_days', 'Delete history after (days)'],
] as const;

function retentionValues(settings: CaptureSettings) {
  return {
    audio_retention_hours: String(settings.audio_retention_hours),
    history_retention_days: String(settings.history_retention_days),
  };
}

function RetentionSettings({
  settings,
  save,
}: {
  settings: CaptureSettings;
  save: (patch: CaptureSettingsUpdate) => Promise<CaptureSettings>;
}) {
  const [values, setValues] = useState(() => retentionValues(settings));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hours = parseRetention(values.audio_retention_hours, 876000);
    const days = parseRetention(values.history_retention_days, 36500);
    if (hours === null || days === null) {
      setMessage({ text: 'Enter whole numbers from 1 to 876,000 hours and 1 to 36,500 days.', error: true });
      return;
    }
    setSaving(true);
    setMessage(undefined);
    try {
      const saved = await save({ audio_retention_hours: hours, history_retention_days: days });
      setValues(retentionValues(saved));
      setMessage({ text: 'Saved.' });
    } catch (err) {
      setMessage({ text: `Could not save retention settings: ${String(err)}`, error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <details>
      <summary className="cursor-default py-2.5">Storage</summary>
      <form onSubmit={submit} className="pb-3" noValidate>
        {retentionFields.map(([key, label]) => (
          <label className={row} key={key}>
            <span>{label}</span>
            <input
              className={`${field} w-20 shrink-0 text-right tabular-nums`}
              type="text"
              inputMode="numeric"
              value={values[key]}
              onChange={(event) => {
                setValues({ ...values, [key]: event.target.value });
                if (!message?.error) setMessage(undefined);
              }}
              disabled={saving}
            />
          </label>
        ))}
        {message && (
          <p role={message.error ? 'alert' : 'status'} className={message.error ? 'py-2 text-destructive' : 'py-2 text-muted-foreground'}>
            {message.text}
          </p>
        )}
        <button className={button} type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </form>
    </details>
  );
}
