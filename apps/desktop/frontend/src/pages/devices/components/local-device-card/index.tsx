import { Fragment, type ReactNode } from 'react';
import { shortDeviceId } from '@/lib/format';
import type { DesktopDevice, DesktopStatus } from '@/lib/types';
import { eyebrow } from '@/lib/ui';
import { Card } from '@/components/card';
import { Divider } from '@/components/divider';
import { Icon } from '@/components/icon';
import { Tag } from '@/components/tag';
import { devicePlatform } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface LocalDeviceCardProps {
  status: DesktopStatus;
  localDevice?: DesktopDevice;
  onlineCount: number;
  serverStateLabel: string;
}

/** 本机卡片：身份信息和四个状态指标并排，不再是四个小胶囊。 */
export function LocalDeviceCard({ status, localDevice, onlineCount, serverStateLabel }: LocalDeviceCardProps) {
  const { t } = useTranslation();
  const running = status.local_ready !== false;
  const metrics: Array<{ key: string; label: string; value: ReactNode }> = [
    {
      key: 'status',
      label: t('pages-devices:local-device-card.this-devices-status'),
      value: (
        <Tag tone={running ? 'success' : 'neutral'} dot>
          {running ? t('pages-devices:local-device-card.running') : t('pages-devices:local-device-card.opening')}
        </Tag>
      ),
    },
    {
      key: 'online',
      label: t('pages-devices:local-device-card.online-devices'),
      value: (
        <>
          {onlineCount}
          <span className="ml-1 text-caption font-medium text-muted">{t('common:unit-devices')}</span>
        </>
      ),
    },
    {
      key: 'lan',
      label: t('pages-devices:local-device-card.lan-devices'),
      value: (
        <>
          {status.lan_devices.length}
          <span className="ml-1 text-caption font-medium text-muted">{t('common:unit-devices')}</span>
        </>
      ),
    },
    {
      key: 'server',
      label: t('pages-devices:local-device-card.server-access'),
      value: <span className="whitespace-nowrap">{serverStateLabel}</span>,
    },
  ];
  return (
    <Card aria-label={t('pages-devices:local-device-card.this-device')}>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper-raised">
            <Icon name="monitor" size={22} />
          </span>
          <div className="min-w-0">
            <p className={eyebrow}>{t('pages-devices:local-device-card.this-device-this-device')}</p>
            <h2 className="font-display text-title font-semibold tracking-[-0.02em] text-ink">
              {status.device_name || t('common:this-device-2')}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
              <span>
                {devicePlatform(localDevice?.platform ?? 0)} {t('pages-devices:local-device-card.desktop')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono" title={status.device_id}>
                {shortDeviceId(status.device_id)}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-stretch gap-y-3">
          {metrics.map((metric, index) => (
            <Fragment key={metric.key}>
              {index > 0 ? <Divider type="vertical" /> : null}
              <div className="flex min-w-24 flex-col justify-center gap-1">
                <span className="text-caption font-semibold text-faint">{metric.label}</span>
                <strong className="text-title font-semibold leading-tight text-ink">{metric.value}</strong>
              </div>
            </Fragment>
          ))}
        </div>
      </div>
    </Card>
  );
}
