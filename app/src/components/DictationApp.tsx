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
import { isSTTLanguageSupported } from '@/lib/constants/stt';
import { useCaptureRecordingSession } from '@/lib/hooks/useCaptureRecordingSession';
import { useDictationReadiness } from '@/lib/hooks/useDictationReadiness';
import { useChordSync } from '@/lib/hooks/useChordSync';
import { useCaptureSettings } from '@/lib/hooks/useSettings';
import { defaultChordKeys, displayLabelForKey } from '@/lib/utils/keyCodes';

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
    onFinalText: (text, capture) => {
      void copy(text, capture.id);
    },
  });
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen('capture:created', () => {
      setHistoryPage(0);
      queryClient.invalidateQueries({ queryKey: ['captures'] });
      queryClient.invalidateQueries({ queryKey: ['model-status'] });
    });
    return () => {
      void unlisten.then((fn) => fn()).catch(console.warn);
    };
  }, [queryClient]);
  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen<string>('capture:copy-error', ({ payload }) => {
      setError('Copy or paste failed: ' + payload);
    });
    return () => { void subscription.then((unsubscribe) => unsubscribe()).catch(console.warn); };
  }, []);
  const pushKeys = settings?.chord_push_to_talk_keys ?? defaultChordKeys('push');
  const toggleKeys = settings?.chord_toggle_to_talk_keys ?? defaultChordKeys('toggle');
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
                  {session.pillState === 'starting'
                    ? 'Starting microphone…'
                    : session.isRecording
                      ? 'Listening…'
                      : session.isBusy
                        ? 'Transcribing…'
                        : settingsError
                          ? 'Transcription unavailable'
                          : readiness.isLoading
                          ? 'Checking transcription model…'
                          : readiness.stt?.ready ? 'Ready to dictate' : 'Transcription unavailable'}
                </h2>
                <p className="text-sm text-muted-foreground mt-1">
                  {session.errorMessage ||
                    (settingsError
                      ? 'Could not load settings.'
                      : readiness.isError
                      ? 'Could not check the transcription model.'
                      : readiness.isLoading
                        ? 'Checking local files…'
                        : readiness.stt?.ready
                          ? 'Your words stay on this Mac.'
                          : 'Download a transcription model in Settings to begin.')}
                </p>
              </div>
              <button
                className="rounded-full bg-primary text-primary-foreground p-4 disabled:opacity-50"
                aria-label={session.isRecording ? 'Stop recording' : 'Start recording'}
                disabled={
                  !session.isRecording &&
                  (session.isBusy || session.pillState === 'starting' || !readiness.stt?.ready)
                }
                onClick={session.toggleRecording}
              >
                {session.isRecording ? <Square className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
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
                      language: isSTTLanguageSupported(model, language) ? language : 'auto',
                    });
                  }}
                >
                  <option value="parakeet-v3">Parakeet v3 (Q8)</option>
                  <option value="base">Whisper Base</option>
                  <option value="small">Whisper Small</option>
                  <option value="medium">Whisper Medium</option>
                  <option value="large">Whisper Large</option>
                  <option value="turbo">Whisper Turbo</option>
                </select>
              </label>
              <label className="block text-sm mt-4">
                Language
                <select
                  className="mt-1 w-full rounded-lg border border-border bg-background p-2"
                  value={language}
                  onChange={(e) => update({ language: e.target.value })}
                >
                  <option value="auto">Automatic</option>
                  <option value="de">German</option>
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  {!['auto', 'de', 'en', 'es', 'fr', 'ja', 'zh', 'hi'].includes(language) && (
                    <option value={language}>{language}</option>
                  )}
                  {isSTTLanguageSupported(sttModel, 'ja') && <option value="ja">Japanese</option>}
                  {isSTTLanguageSupported(sttModel, 'zh') && <option value="zh">Chinese</option>}
                  {isSTTLanguageSupported(sttModel, 'hi') && <option value="hi">Hindi</option>}
                </select>
              </label>
              {models.isLoading && <p role="status">Loading models…</p>}
              {models.isError && <p role="alert">Could not load models. Reopen Settings to retry.</p>}
              <div className="mt-5 divide-y divide-border">
                {models.data?.models.map((model) => (
                  <div
                    key={model.model_name}
                    className="py-3 flex items-center justify-between gap-3"
                  >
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
                              : model.size_mb == null
                                ? 'Not downloaded'
                                : `${model.size_mb} MB`}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {model.loaded && (
                        <button
                          className={button}
                          disabled={modelAction.isPending}
                          onClick={() =>
                            modelAction.mutate({ name: model.model_name, action: 'unload' })
                          }
                        >
                          Unload
                        </button>
                      )}
                      {model.downloaded ? (
                        deleteModel === model.model_name ? (
                          <>
                            <button className={button} onClick={() => setDeleteModel(null)}>
                              Cancel
                            </button>
                            <button
                              className={button}
                              disabled={modelAction.isPending}
                              onClick={() =>
                                modelAction.mutate({ name: model.model_name, action: 'delete' })
                              }
                            >
                              Confirm delete
                            </button>
                          </>
                        ) : (
                          <button
                            className={button}
                            disabled={model.loaded || modelAction.isPending}
                            onClick={() => setDeleteModel(model.model_name)}
                          >
                            Delete
                          </button>
                        )
                      ) : (
                        <button
                          className={button}
                          disabled={model.downloading || modelAction.isPending}
                          onClick={() =>
                            modelAction.mutate({ name: model.model_name, action: 'download' })
                          }
                        >
                          Download
                        </button>
                      )}
                    </div>
                  </div>
                ))}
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

function RetentionSettings({
  settings,
  save,
}: {
  settings: CaptureSettings;
  save: (patch: CaptureSettingsUpdate) => Promise<CaptureSettings>;
}) {
  const [audio, setAudio] = useState(String(settings.audio_retention_hours));
  const [history, setHistory] = useState(String(settings.history_retention_days));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hours = parseRetention(audio, 876000);
    const days = parseRetention(history, 36500);
    if (hours === null || days === null) {
      setError('Enter whole numbers from 1 to 876,000 hours and 1 to 36,500 days.');
      setMessage(null);
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await save({ audio_retention_hours: hours, history_retention_days: days });
      setAudio(String(saved.audio_retention_hours));
      setHistory(String(saved.history_retention_days));
      setMessage('Retention settings saved.');
    } catch (err) {
      setError(`Could not save retention settings: ${String(err)}`);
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
        <label className="block text-sm">
          Delete dictation audio after (hours)
          <input
            className="mt-1 w-full rounded-lg border border-border bg-background p-2"
            type="text"
            inputMode="numeric"
            value={audio}
            onChange={(event) => {
              setAudio(event.target.value);
              setMessage(null);
            }}
            disabled={saving}
          />
        </label>
        <label className="block text-sm">
          Delete history after (days)
          <input
            className="mt-1 w-full rounded-lg border border-border bg-background p-2"
            type="text"
            inputMode="numeric"
            value={history}
            onChange={(event) => {
              setHistory(event.target.value);
              setMessage(null);
            }}
            disabled={saving}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm text-muted-foreground">
            {message}
          </p>
        )}
        <button className={button} type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save retention settings'}
        </button>
      </form>
    </section>
  );
}
