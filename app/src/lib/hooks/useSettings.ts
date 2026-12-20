import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api/client';
import type { CaptureSettingsUpdate } from '@/lib/api/types';

const CAPTURE_SETTINGS_KEY = ['settings', 'captures'] as const;

export function useCaptureSettings() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: CAPTURE_SETTINGS_KEY,
    queryFn: () => apiClient.getCaptureSettings(),
    staleTime: Infinity,
  });

  const mutation = useMutation({
    mutationFn: (patch: CaptureSettingsUpdate) => apiClient.updateCaptureSettings(patch),
    scope: { id: 'capture-settings' },
    onSuccess: (data) => { queryClient.setQueryData(CAPTURE_SETTINGS_KEY, data); },
    onSettled: (_data, _err, patch) => {
      if (patch.stt_model !== undefined) {
        queryClient.invalidateQueries({ queryKey: ['capture-readiness'] });
      }
    },
  });

  return {
    settings: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    saveError: mutation.error,
    resetSaveError: mutation.reset,
    update: mutation.mutate,
    updateAsync: mutation.mutateAsync,
  };
}
