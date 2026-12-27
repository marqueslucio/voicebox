import { useEffect } from 'react';
import { readPreference } from '@/lib/preferences';

export function useThemeSync() {
  useEffect(() => {
    const theme = readPreference('voicebox-ui', 'theme') ?? 'system';
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.classList.toggle('dark', theme === 'system' ? scheme.matches : theme === 'dark');
    };
    apply();
    if (theme === 'system') {
      scheme.addEventListener('change', apply);
      return () => scheme.removeEventListener('change', apply);
    }
  }, []);
}
