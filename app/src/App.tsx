import { DictationApp } from '@/components/DictationApp';
import { useEffect, useState } from 'react';
import voiceboxLogo from '@/assets/voicebox-logo.png';
import { DictateWindow } from '@/components/DictateWindow/DictateWindow';
import { TitleBarDragRegion } from '@/components/TitleBarDragRegion';
import { useThemeSync } from '@/hooks/useThemeSync';
import { TOP_SAFE_AREA_PADDING } from '@/lib/constants/ui';
import { queryClient } from '@/lib/queryClient';
import { cn } from '@/lib/utils/cn';
import { usePlatform } from '@/platform/PlatformContext';
import { useServerStore } from '@/stores/serverStore';

function isDictateView(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('view') === 'dictate';
}

export function notifyServerReady(markReady: () => void): void {
  queryClient.invalidateQueries();
  markReady();
}

function App() {
  useThemeSync();

  // The dictate window runs in a separate Tauri webview that must skip
  // server bootstrap (the main window owns that lifecycle) and render only
  // the floating recording surface. Split into a sibling component so the
  // main app's hooks are not called on the dictate path.
  if (isDictateView()) {
    return <DictateWindow />;
  }
  return <MainApp />;
}

function MainApp() {
  const platform = usePlatform();
  const [serverReady, setServerReady] = useState(false);
  const [startupError, setStartupError] = useState<string | null>(null);
  useEffect(() => {
    if (!platform.metadata.isTauri || !import.meta.env.PROD) {
      setServerReady(true);
      return;
    }
    let ignore = false;
    platform.lifecycle.startServer(false, useServerStore.getState().customModelsDir)
      .then((serverUrl) => {
        if (ignore) return;
        useServerStore.getState().setServerUrl(serverUrl);
        notifyServerReady(() => setServerReady(true));
      })
      .catch((error) => {
        if (!ignore) setStartupError(error instanceof Error ? error.message : String(error));
      });
    return () => { ignore = true; };
  }, [platform.metadata.isTauri, platform.lifecycle]);

  // Show loading screen while server is starting in Tauri
  if (platform.metadata.isTauri && !serverReady) {
    return (
      <div
        className={cn(
          'min-h-screen bg-background flex items-center justify-center',
          TOP_SAFE_AREA_PADDING,
        )}
      >
        <TitleBarDragRegion />
        <div className="text-center space-y-6">
          <div className="flex justify-center relative">
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-48 h-48 rounded-full bg-accent/20 blur-3xl" />
            </div>
            <img
              src={voiceboxLogo}
              alt="Voicebox"
              className="w-48 h-48 object-contain animate-fade-in-scale relative z-10"
            />
          </div>
          {startupError ? (
            <div className="animate-fade-in-delayed max-w-md mx-auto space-y-3">
              <p className="text-lg font-medium text-destructive">Server startup failed</p>
              <p className="text-sm text-muted-foreground">{startupError}</p>
              <button
                type="button"
                className="mt-2 px-4 py-2 text-sm rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                onClick={() => {
                  setStartupError(null);
                  window.location.reload();
                }}
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="animate-fade-in-delayed">
              <span className="shiny-text inline-block text-lg font-medium text-muted-foreground">
                Starting local transcription…
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  return <DictationApp />;
}

export default App;
