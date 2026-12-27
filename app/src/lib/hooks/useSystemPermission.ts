import { useQuery } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect } from 'react';
import { usePlatform } from '@/platform/PlatformContext';

export function useSystemPermission(kind: 'accessibility' | 'input_monitoring') {
  const { metadata } = usePlatform();
  const query = useQuery({
    queryKey: ['system-permission', kind],
    queryFn: () => invoke<boolean>(`check_${kind}_permission`),
    enabled: metadata.isTauri,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (!metadata.isTauri || kind !== 'accessibility') return;
    const subscription = listen('system:accessibility-missing', () => { void query.refetch(); });
    return () => { void subscription.then((unsubscribe) => unsubscribe()).catch(console.warn); };
  }, [metadata.isTauri, kind, query.refetch]);
  return {
    needsPermission: metadata.isTauri && query.data !== true,
    checking: query.isFetching,
    recheck: async () => !metadata.isTauri || (await query.refetch()).data === true,
    openSettings: async () => { await invoke(`open_${kind}_settings`); },
  };
}
