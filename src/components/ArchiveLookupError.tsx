import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

export function ArchiveLookupError({ retry, pending }: { retry: () => void; pending: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="container py-6 space-y-4" role="alert">
      <p>{t('profilePage.failedToLoadVideos')}</p>
      <Button variant="outline" disabled={pending} onClick={retry}>{t('profilePage.tryAgain')}</Button>
    </div>
  );
}
