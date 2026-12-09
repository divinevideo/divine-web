// ABOUTME: Toggle component for filtering to show only verified videos
// ABOUTME: Allows users to filter feeds to show only ProofMode verified content

import { CheckCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

interface VerifiedOnlyToggleProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  descriptionId?: string;
  className?: string;
}

export function VerifiedOnlyToggle({ enabled, onToggle, descriptionId, className }: VerifiedOnlyToggleProps) {
  const { t } = useTranslation();
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Switch id="verified-only" checked={enabled} onCheckedChange={onToggle} aria-describedby={descriptionId} />
      <Label htmlFor="verified-only" className="flex items-center gap-2 cursor-pointer text-sm text-foreground">
        <CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
        <span>{t('discovery.verifiedOnly')}</span>
      </Label>
    </div>
  );
}
