import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { DictationApp } from '@/components/DictationApp';
import { DictateWindow } from '@/components/DictateWindow/DictateWindow';
import { TitleBarDragRegion } from '@/components/TitleBarDragRegion';
import { Button } from '@/components/ui/button';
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
      <div className="app-shell flex h-screen flex-col text-[13px]">
        <TitleBarDragRegion />
        <main className="flex-1 overflow-y-auto px-6 pb-8">
          <div className="flex min-h-full flex-col items-center justify-center gap-3 text-center">
            {startupError ? (
              <>
                <h1 className="font-medium">Voicebox could not start</h1>
                <p role="alert" className="max-w-full break-words text-xs text-muted-foreground">
                  {startupError}
                </p>
                <Button size="sm" onClick={() => window.location.reload()}>Retry</Button>
              </>
            ) : (
              <output className="text-muted-foreground">Starting…</output>
            )}
          </div>
        </main>
      </div>
    );
  }

  return <DictationApp />;
}

export default App;
