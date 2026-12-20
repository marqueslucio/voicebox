import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api/client';
import { useSystemPermission } from '@/lib/hooks/useSystemPermission';

export function useDictationReadiness(selectedModel: string | undefined) {
  const { needsPermission } = useSystemPermission('input_monitoring');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['capture-readiness', selectedModel],
    enabled: !!selectedModel,
    queryFn: () => apiClient.getCaptureReadiness(),
    refetchInterval: (query) => query.state.status !== 'error' && query.state.data?.stt.ready ? false : 5000,
    refetchOnWindowFocus: 'always',
  });
  const stt = !isError && selectedModel && data?.stt.size === selectedModel ? data.stt : undefined;
  return { isLoading: !selectedModel || isLoading, isError, stt, canRecord: !!stt?.ready && !needsPermission };
}
