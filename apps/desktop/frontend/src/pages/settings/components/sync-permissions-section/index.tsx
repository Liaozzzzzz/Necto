import { useEffect, useState } from 'react';
import { desktop, errorText } from '@/lib/bridge';
import { cn } from '@/lib/cn';
import { CONTENT_MASK_ALL, CONTENT_TYPES, maskAllows } from '@/lib/content';
import type { DesktopStatus } from '@/lib/types';
import { Card } from '@/components/card';
import { Icon } from '@/components/icon';
import { Switch } from '@/components/switch';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface SyncPermissionsSectionProps {
  status: DesktopStatus;
  onRefreshStatus?: () => void | Promise<void>;
}

/**
 * Device-wide content permission defaults. Mirrors the Android app's global
 * permission model: a change applies to every paired device and replaces
 * per-device category overrides; direction master switches are preserved.
 */
export function SyncPermissionsSection({ status, onRefreshStatus }: SyncPermissionsSectionProps) {
  const { t } = useTranslation();
  const defaults = status.sync_permissions ?? {
    send_mask: CONTENT_MASK_ALL,
    receive_mask: CONTENT_MASK_ALL,
  };
  const [sendMask, setSendMask] = useState(defaults.send_mask);
  const [receiveMask, setReceiveMask] = useState(defaults.receive_mask);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setSendMask(defaults.send_mask);
    setReceiveMask(defaults.receive_mask);
  }, [defaults.send_mask, defaults.receive_mask]);

  async function toggle(direction: 'send' | 'recv', type: number, mask: number) {
    if (busy) return;
    const key = `${direction}:${type}`;
    const nextSend = direction === 'send' ? sendMask ^ mask : sendMask;
    const nextRecv = direction === 'recv' ? receiveMask ^ mask : receiveMask;
    setBusy(key);
    setError('');
    try {
      await desktop.setSyncPermissions(nextSend, nextRecv);
      setSendMask(nextSend);
      setReceiveMask(nextRecv);
      await onRefreshStatus?.();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card
      titleId="sync-permissions-title"
      aria-labelledby="sync-permissions-title"
      eyebrow={t('pages-settings:sync-permissions-section.content-permissions')}
      title={t('pages-settings:sync-permissions-section.this-device-sync-permissions')}
    >
      {error && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-caption text-danger"
        >
          <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-line/70">
        <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 bg-paper-deep px-3 py-2 text-caption font-semibold text-muted">
          <span>{t('pages-devices:peer-list.content-type')}</span>
          <span>{t('pages-settings:sync-permissions-section.allow-sending')}</span>
          <span>{t('pages-settings:sync-permissions-section.allow-receiving')}</span>
        </div>
        {CONTENT_TYPES.map((item, index) => {
          const send = maskAllows(sendMask, item.mask);
          const receive = maskAllows(receiveMask, item.mask);
          return (
            <div
              key={item.key}
              className={cn(
                'grid grid-cols-[1fr_7rem_7rem] items-center gap-2 px-3 py-2.5',
                index > 0 && 'border-t border-line/70',
              )}
            >
              <p className="text-body font-medium text-ink-soft">{t(item.label)}</p>
              <Switch
                label={t('pages-settings:sync-permissions-section.allow-sending-content-type', {
                  0: t(item.label),
                })}
                checked={send}
                loading={busy === `send:${index}`}
                disabled={busy !== null}
                onChange={() => void toggle('send', index, item.mask)}
              />
              <Switch
                label={t('pages-settings:sync-permissions-section.allow-receiving-content-type', {
                  0: t(item.label),
                })}
                checked={receive}
                loading={busy === `recv:${index}`}
                disabled={busy !== null}
                onChange={() => void toggle('recv', index, item.mask)}
              />
            </div>
          );
        })}
      </div>
    </Card>
  );
}
