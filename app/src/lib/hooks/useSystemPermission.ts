import { useQuery } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect } from 'react';

export function useSystemPermission(kind: 'accessibility' | 'input_monitoring') {
  const desktop = isTauri();
  const query = useQuery({
    queryKey: ['system-permission', kind],
    queryFn: () => invoke<boolean>(`check_${kind}_permission`),
    enabled: desktop,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (!desktop || kind !== 'accessibility') return;
    const subscription = listen('system:accessibility-missing', () => { void query.refetch(); });
    return () => { void subscription.then((unsubscribe) => unsubscribe()).catch(console.warn); };
  }, [desktop, kind, query.refetch]);
  return {
    needsPermission: desktop && query.data !== true,
    checking: query.isFetching,
    recheck: async () => !desktop || (await query.refetch()).data === true,
    openSettings: async () => { await invoke(`open_${kind}_settings`); },
  };
}
