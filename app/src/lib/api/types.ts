export type WhisperModelSize = 'base' | 'small' | 'medium' | 'large' | 'turbo';

export type STTModel = WhisperModelSize | 'parakeet-v3' | 'cohere-nano';

/**
 * Snapshot of the accessibility-focused UI element at chord-start. Emitted
 * from Rust as part of the ``dictate:start`` payload so the frontend can
 * pass it back to ``paste_final_text`` once the final text is ready.
 */
export interface FocusSnapshot {
  pid: number;
  bundle_id: string | null;
}

export interface CaptureResponse {
  id: string;
  transcript_raw: string;
  transcript_refined?: string | null; // Existing history may still contain refined text.
  created_at: string;
}

export interface CaptureListResponse {
  items: CaptureResponse[];
  total: number;
}

/** The server snapshots the paste preference when it accepts the recording. */
export interface CaptureCreateResponse extends CaptureResponse {
  allow_auto_paste: boolean;
}

export interface CaptureSettings {
  audio_retention_hours: number;
  history_retention_days: number;
  stt_model: STTModel;
  language: string;
  allow_auto_paste: boolean;
  /** Whether the global keyboard hotkey is armed. Off by default — turning
   *  this on triggers the macOS Input Monitoring TCC prompt. */
  hotkey_enabled: boolean;
  /** keytap key names. Defaults are platform-specific right-hand modifiers. */
  chord_push_to_talk_keys: string[];
  /** keytap key names. Toggle adds Space to the platform-specific PTT chord. */
  chord_toggle_to_talk_keys: string[];
}

export type CaptureSettingsUpdate = Partial<CaptureSettings>;

export interface CaptureReadinessResponse {
  stt: { ready: boolean; model_name: string; size: string };
}

export interface ModelStatus {
  error?: string | null;
  model_name: string;
  display_name: string;
  downloaded: boolean;
  downloading: boolean;
  size_mb?: number;
  loaded: boolean;
}

export interface ModelStatusListResponse {
  models: ModelStatus[];
}
