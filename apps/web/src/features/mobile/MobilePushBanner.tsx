'use client';

import { useEffect } from 'react';
import { BellIcon, BellOffIcon, DownloadIcon, Loader2Icon, SmartphoneIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  registerFlightdeckSw,
  useMobilePushAlerts,
  usePwaInstallPrompt,
} from './mobile.service';

export interface MobilePushBannerProps {
  className?: string;
}

export function MobilePushBanner({ className }: MobilePushBannerProps) {
  const install = usePwaInstallPrompt();
  const push = useMobilePushAlerts();

  useEffect(() => {
    void registerFlightdeckSw();
  }, []);

  const showInstall = install.isInstallable;
  const showPush = push.configured && push.supported;

  if (!showInstall && !showPush && !push.ios && !push.error) {
    return null;
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-xl bg-card px-3.5 py-2.5 text-sm shadow-xs',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground">
            {push.subscribed ? (
              <BellIcon className="size-4" />
            ) : install.isInstallable ? (
              <SmartphoneIcon className="size-4" />
            ) : (
              <BellOffIcon className="size-4 text-muted-foreground" />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-foreground">
              {push.subscribed ? 'Push alerts active' : 'Stay alerted on mobile'}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {push.subscribed
                ? 'Agent completions, failures & CI breaks'
                : push.ios
                  ? 'Add to Home Screen to enable push alerts'
                  : 'Get pinged when agents finish or CI breaks'}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {showInstall && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-9 gap-1.5 rounded-lg px-3 text-xs font-medium"
              onClick={() => void install.promptInstall()}
            >
              <DownloadIcon className="size-3.5" />
              Install
            </Button>
          )}

          {showPush && (
            <Button
              type="button"
              size="sm"
              variant={push.subscribed ? 'outline' : 'default'}
              disabled={push.busy || push.permission === 'denied'}
              aria-pressed={push.subscribed}
              className="h-9 gap-1.5 rounded-lg px-3 text-xs font-medium"
              onClick={() => void push.toggle()}
            >
              {push.busy ? (
                <Loader2Icon className="size-3.5 animate-spin" />
              ) : push.subscribed ? (
                <BellOffIcon className="size-3.5" />
              ) : (
                <BellIcon className="size-3.5" />
              )}
              {push.subscribed ? 'Mute Alerts' : 'Enable Push Alerts'}
            </Button>
          )}
        </div>
      </div>

      {push.error && (
        <p role="alert" className="text-xs text-destructive-text">
          {push.error}
        </p>
      )}
    </div>
  );
}
