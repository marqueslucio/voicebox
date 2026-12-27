import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

import { useSystemPermission } from '@/lib/hooks/useSystemPermission';

export function PermissionNotice({ kind }: { kind: 'accessibility' | 'input_monitoring' }) {
  const { t } = useTranslation();
  const { needsPermission, checking, recheck, openSettings } = useSystemPermission(kind);
  const key = `captures.permissions.${kind === 'accessibility' ? 'accessibility' : 'inputMonitoring'}`;
  const [stillMissing, setStillMissing] = useState(false);

  const handleRecheck = useCallback(async () => {
    setStillMissing(false);
    const trusted = await recheck();
    if (!trusted) setStillMissing(true);
  }, [recheck]);

  if (!needsPermission) return null;

  return (
    <div className="space-y-2 pb-3">
      <p>{t(`${key}.title`)}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={openSettings}>{t(`${key}.openSettings`)}</Button>
        <Button variant="outline" size="sm" onClick={handleRecheck} disabled={checking}>
          {checking ? t(`${key}.rechecking`) : t(`${key}.recheck`)}
        </Button>
      </div>
      {stillMissing && !checking && (
        <p role="alert" className="text-xs text-muted-foreground">{t(`${key}.stillMissing`)}</p>
      )}
    </div>
  );
}
