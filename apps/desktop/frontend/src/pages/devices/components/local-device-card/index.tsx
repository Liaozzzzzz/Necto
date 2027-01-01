import { formatDateTime, shortDeviceId } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopDevice, DesktopStatus } from '@/lib/types';
import { eyebrow, panel } from '@/lib/ui';
import { Icon } from '@/components/icon';
import { devicePlatform } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface LocalDeviceCardProps {
  status: DesktopStatus;
  localDevice?: DesktopDevice;
  remoteCount: number;
  qrBusy: boolean;
  onOpenQr: () => void;
}

function StatusChip({ label, value, tone = 'idle' }: { label: string; value: string; tone?: 'on' | 'idle' }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-2.5 py-1 text-caption text-muted">
      <span className={cn('size-1.5 rounded-full', tone === 'on' ? 'bg-moss' : 'bg-faint')} />
      {label}
      <span className="font-semibold tabular-nums text-ink-soft">{value}</span>
    </span>
  );
}

/** 本机卡片：紧凑信息行（名称、平台、设备 ID、二维码入口、4 个状态 chip）。 */
export function LocalDeviceCard({ status, localDevice, remoteCount, qrBusy, onOpenQr }: LocalDeviceCardProps) {
  const { t } = useTranslation();
  const running = status.local_ready !== false;
  return (
    <section className={cn(panel, 'px-5 py-4')} aria-label={t('pages-devices:local-device-card.this-device')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-pine-900 text-paper shadow-card">
          <Icon name="monitor" size={18} />
        </span>
        <div className="min-w-0">
          <p className={eyebrow}>{t('pages-devices:local-device-card.this-device-this-device')}</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="font-display text-title font-semibold tracking-[-0.02em] text-ink">
              {status.device_name || t('common:this-device-2')}
            </h2>
            <span className="text-caption text-muted">
              {devicePlatform(localDevice?.platform ?? 0)} {t('pages-devices:local-device-card.desktop')}
            </span>
            <span className="break-all font-mono text-caption text-faint" title={status.device_id}>
              {t('common:device-id')} {shortDeviceId(status.device_id)}
            </span>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <StatusChip
            label={t('pages-devices:local-device-card.this-devices-status')}
            value={
              running ? t('pages-devices:local-device-card.running') : t('pages-devices:local-device-card.opening')
            }
            tone={running ? 'on' : 'idle'}
          />
          <StatusChip
            label={t('common:this-devices-history')}
            value={t('common:entries', { count: status.history_count, 0: status.history_count })}
          />
          <StatusChip
            label={t('pages-devices:local-device-card.other-devices')}
            value={t('pages-devices:local-device-card.devices', { count: remoteCount, 0: remoteCount })}
          />
          <StatusChip
            label={t('common:recently-captured')}
            value={status.last_capture_ms ? formatDateTime(status.last_capture_ms) : t('common:not-captured-yet')}
          />
          <button
            type="button"
            aria-label={t('common:this-devices-qr-code')}
            title={t('common:this-devices-qr-code')}
            onClick={onOpenQr}
            disabled={qrBusy}
            className="grid size-[38px] shrink-0 place-items-center rounded-xl border border-line-strong bg-paper-raised text-muted transition hover:border-pine-700/40 hover:text-ink disabled:opacity-50"
          >
            <Icon name={qrBusy ? 'spinner' : 'qr'} size={17} className={qrBusy ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>
    </section>
  );
}
