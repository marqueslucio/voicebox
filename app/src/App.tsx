import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import voiceboxLogo from '@/assets/voicebox-logo.png';
import { DictationApp } from '@/components/DictationApp';
import { DictateWindow } from '@/components/DictateWindow/DictateWindow';
import { TitleBarDragRegion } from '@/components/TitleBarDragRegion';
import { useThemeSync } from '@/hooks/useThemeSync';
import { needsServerStartup, startServer } from '@/lib/api/server';
import { queryClient } from '@/lib/queryClient';

function App() {
  useThemeSync();

  // The floating webview shares the server started by the main window.
  const dictating = new URLSearchParams(window.location.search).get('view') === 'dictate';
  return (
    <QueryClientProvider client={queryClient}>
      {dictating ? <DictateWindow /> : <MainApp />}
    </QueryClientProvider>
  );
}

function MainApp() {
  const [serverReady, setServerReady] = useState(!needsServerStartup);
  const [startupError, setStartupError] = useState<string | null>(null);
  useEffect(() => {
    if (!needsServerStartup) return;
    let active = true;
    void startServer().then(() => {
      if (active) setServerReady(true);
    }).catch((error) => {
      if (active) setStartupError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, []);

  if (!serverReady) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center pt-12">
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
                onClick={() => window.location.reload()}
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
