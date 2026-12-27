import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Check, Copy, Mic, Settings2, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import logo from '@/assets/voicebox-logo.png';
import { PermissionNotice } from '@/components/PermissionNotice';
import { ChordPicker } from '@/components/ChordPicker/ChordPicker';
import { TitleBarDragRegion } from '@/components/TitleBarDragRegion';
import { apiClient } from '@/lib/api/client';
import type { CaptureSettings, CaptureSettingsUpdate, STTModel } from '@/lib/api/types';
import { parseRetention } from '@/lib/retention';
import { COHERE_NANO_EXTRA_LANGUAGES, getSTTLanguage, isSTTLanguageSupported, STT_MODEL_NAMES } from '@/lib/constants/stt';
import { useCaptureRecordingSession } from '@/lib/hooks/useCaptureRecordingSession';
import { useDictationReadiness } from '@/lib/hooks/useDictationReadiness';
import { useChordSync } from '@/lib/hooks/useChordSync';
import { useCaptureSettings } from '@/lib/hooks/useSettings';
import { DEFAULT_CHORDS, displayLabelForKey } from '@/lib/utils/keyCodes';

const button =
  'rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50';

export function DictationApp() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<'history' | 'settings'>('history');
  const [historyPage, setHistoryPage] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chord, setChord] = useState<'push' | 'toggle' | null>(null);
  const [deleteModel, setDeleteModel] = useState<string | null>(null);
  const { settings, isError: settingsError, saveError, resetSaveError, update, updateAsync } = useCaptureSettings();
  const readiness = useDictationReadiness(settings?.stt_model);
  useChordSync(settings, readiness.canRecord && chord === null, setError);
  const captures = useQuery({
    queryKey: ['captures', historyPage],
    queryFn: () => apiClient.listCaptures(50, historyPage * 50),
    refetchInterval: 60_000,
  });
  useEffect(() => {
    if (!captures.data) return;
    const lastPage = Math.max(0, Math.ceil(captures.data.total / 50) - 1);
    if (historyPage > lastPage) setHistoryPage(lastPage);
  }, [captures.data, historyPage]);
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
    onCaptureCreated: () => setHistoryPage(0),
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

  return (
    <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden pt-8">
      <TitleBarDragRegion />
      <header className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <img src={logo} alt="" className="h-10 w-10 object-contain" />
          <div>
            <h1 className="font-semibold text-lg leading-tight">Voicebox</h1>
            <p className="text-xs text-muted-foreground">Private, local dictation</p>
          </div>
        </div>
        <nav className="flex gap-1 rounded-lg bg-muted p-1" aria-label="Navigation">
          <button
            className={`${button} border-0 ${page === 'history' ? 'bg-background shadow-sm' : ''}`}
            onClick={() => setPage('history')}
          >
            Dictation
          </button>
          <button
            className={`${button} border-0 ${page === 'settings' ? 'bg-background shadow-sm' : ''}`}
            onClick={() => setPage('settings')}
          >
            <Settings2 className="w-4 h-4" />
            <span className="sr-only">Settings</span>
          </button>
        </nav>
      </header>
      {(error || saveError) && (
        <div
          role="alert"
          className="mx-6 mt-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive"
        >
          {error || `Could not save settings: ${String(saveError)}`}
          <button className="float-right" onClick={() => { setError(null); resetSaveError(); }} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <main className="flex-1 overflow-y-auto px-6 py-6">
        {page === 'history' ? (
          <>
            <section className="rounded-xl border border-border bg-muted/30 p-5 flex items-center justify-between gap-4">
              <div>
                <h2 className="font-semibold">
                  {status.phase === 'starting'
                    ? 'Starting microphone…'
                    : recording
                      ? 'Listening…'
                      : busy
                        ? 'Transcribing…'
                        : settingsError
                          ? 'Transcription unavailable'
                          : readiness.isLoading
                          ? 'Checking transcription model…'
                          : readiness.stt?.ready ? 'Ready to dictate' : 'Transcription unavailable'}
                </h2>
                <p className="text-sm text-muted-foreground mt-1">
                  {status.phase === 'error'
                    ? status.message
                    : settingsError
                      ? 'Could not load settings.'
                      : readiness.isError
                      ? 'Could not check the transcription model.'
                      : readiness.isLoading
                        ? 'Checking local files…'
                        : readiness.stt?.ready
                          ? 'Your words stay on this Mac.'
                          : 'Download a transcription model in Settings to begin.'}
                </p>
              </div>
              <button
                className="rounded-full bg-primary text-primary-foreground p-4 disabled:opacity-50"
                aria-label={recording ? 'Stop recording' : 'Start recording'}
                disabled={
                  !recording &&
                  (busy || status.phase === 'starting' || !readiness.stt?.ready)
                }
                onClick={session.toggleRecording}
              >
                {recording ? <Square className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>
            </section>
            <div className="flex items-baseline justify-between mt-8 mb-3">
              <h2 className="font-semibold">History</h2>
              <span className="text-xs text-muted-foreground">
                {captures.data?.total ?? 0} captures
              </span>
            </div>
            {captures.isError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load history.
              </p>
            )}
            {captures.isLoading && (
              <p className="text-sm text-muted-foreground">Loading history…</p>
            )}
            {captures.data?.items.length === 0 && (
              <p className="text-sm text-muted-foreground py-6">
                Your dictations will appear here.
              </p>
            )}
            <div className="divide-y divide-border">
              {captures.data?.items.map((capture) => {
                const text = capture.transcript_refined || capture.transcript_raw;
                return (
                  <article key={capture.id} className="py-4 flex gap-4 items-start">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm whitespace-pre-wrap break-words">
                        {text || 'No transcript'}
                      </p>
                      <p className="text-xs text-muted-foreground mt-2">
                        {new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(capture.created_at) ? capture.created_at : `${capture.created_at}Z`).toLocaleString()}
                      </p>
                    </div>
                    <button
                      className={button}
                      disabled={!text}
                      onClick={() => void copy(text, capture.id)}
                      aria-label="Copy transcript"
                    >
                      {copied === capture.id ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </article>
                );
              })}
            </div>
            {(captures.data?.total ?? 0) > 50 && (
              <div className="flex items-center justify-between pt-5">
                <button
                  className={button}
                  disabled={historyPage === 0}
                  onClick={() => setHistoryPage((n) => n - 1)}
                >
                  Newer
                </button>
                <span className="text-xs text-muted-foreground">
                  Page {historyPage + 1} of {Math.ceil((captures.data?.total ?? 0) / 50)}
                </span>
                <button
                  className={button}
                  disabled={(historyPage + 1) * 50 >= (captures.data?.total ?? 0)}
                  onClick={() => setHistoryPage((n) => n + 1)}
                >
                  Older
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-8">
            <section>
              <h2 className="font-semibold text-lg">Transcription</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Choose a local model and language.
              </p>
              <label className="block text-sm mt-4">
                Model
                <select
                  className="mt-1 w-full rounded-lg border border-border bg-background p-2"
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
              <label className="block text-sm mt-4">
                Language
                <select
                  className="mt-1 w-full rounded-lg border border-border bg-background p-2"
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
              {models.isLoading && <output className="block">Loading models…</output>}
              {models.isError && <p role="alert">Could not load models. Reopen Settings to retry.</p>}
              <div className="mt-5 divide-y divide-border">
                {models.data?.models.map((model) => {
                  const name = model.model_name;
                  const confirmingDelete = model.downloaded && deleteModel === name;
                  const action = model.downloaded ? 'delete' : 'download';
                  const label = confirmingDelete ? 'Confirm delete' : model.downloaded ? 'Delete' : 'Download';
                  const unavailable = model.downloaded ? model.loaded && !confirmingDelete : model.downloading;
                  return (
                    <div key={name} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium">{model.display_name}</p>
                        {model.error && !model.downloading && (
                          <p role="alert" className="text-sm text-destructive">{model.error}</p>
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
                      <div className="flex gap-2">
                        {model.loaded && (
                          <button
                            className={button}
                            disabled={modelAction.isPending}
                            onClick={() => modelAction.mutate({ name, action: 'unload' })}
                          >
                            Unload
                          </button>
                        )}
                        {confirmingDelete && (
                          <button className={button} onClick={() => setDeleteModel(null)}>Cancel</button>
                        )}
                        <button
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
                })}
              </div>
            </section>
            {settingsError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load settings.
              </p>
            )}
            {settings && <RetentionSettings settings={settings} save={updateAsync} />}
            <section>
              <h2 className="font-semibold text-lg">Shortcuts & permissions</h2>
              <label className="flex items-center justify-between py-4 text-sm">
                Global shortcuts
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
                <div className="flex items-center justify-between py-3 text-sm" key={kind}>
                  <span>{kind === 'push' ? 'Hold to dictate' : 'Toggle dictation'}</span>
                  <button className={button} onClick={() => setChord(kind)}>
                    {(kind === 'push' ? pushKeys : toggleKeys).map(displayLabelForKey).join(' + ')}
                  </button>
                </div>
              ))}
              <ChordPicker
                open={chord !== null}
                title={chord === 'push' ? 'Hold to dictate' : 'Toggle dictation'}
                description="Press your preferred shortcut."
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
              <label className="flex items-center justify-between py-4 text-sm">
                Paste into the focused app
                <input
                  type="checkbox"
                  checked={settings?.allow_auto_paste ?? true}
                  onChange={(e) => update({ allow_auto_paste: e.target.checked })}
                />
              </label>
              {(settings?.allow_auto_paste ?? true) && <PermissionNotice kind="accessibility" />}
              <p className="text-xs text-muted-foreground mt-4">
                Microphone access is managed in macOS System Settings → Privacy &amp; Security →
                Microphone.
              </p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

const retentionFields = [
  ['audio_retention_hours', 'Delete dictation audio after (hours)'],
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
      setMessage({ text: 'Retention settings saved.' });
    } catch (err) {
      setMessage({ text: `Could not save retention settings: ${String(err)}`, error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <h2 className="font-semibold text-lg">Storage</h2>
      <p className="text-sm text-muted-foreground mt-1">
        Transcripts remain available to copy until their history period expires. Cleanup runs on
        startup and hourly.
      </p>
      <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
        {retentionFields.map(([key, label]) => (
          <label className="block text-sm" key={key}>
            {label}
            <input
              className="mt-1 w-full rounded-lg border border-border bg-background p-2"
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
          <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
            {message.text}
          </p>
        )}
        <button className={button} type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save retention settings'}
        </button>
      </form>
    </section>
  );
}
