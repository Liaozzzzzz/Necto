import { useEffect, useState } from 'react';
import { desktop, errorText } from '@/lib/bridge';
import { CONTENT_MASK_ALL, CONTENT_TYPES, maskAllows } from '@/lib/content';
import { cn } from '@/lib/cn';
import type { DesktopStatus } from '@/lib/types';
import { Icon } from '@/components/icon';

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
  const [saved, setSaved] = useState(false);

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
    setSaved(false);
    try {
      await desktop.setSyncPermissions(nextSend, nextRecv);
      setSendMask(nextSend);
      setReceiveMask(nextRecv);
      setSaved(true);
      await onRefreshStatus?.();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="rounded-[16px] border border-line bg-paper-raised p-6 shadow-card"
      aria-labelledby="sync-permissions-title"
    >
      <p className="text-caption font-semibold uppercase tracking-[0.22em] text-muted">
        {t('pages-settings:sync-permissions-section.content-permissions')}
      </p>
      <h2
        id="sync-permissions-title"
        className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
      >
        {t('pages-settings:sync-permissions-section.global-content-permissions')}
      </h2>
      <p className="mt-2 max-w-[720px] text-caption leading-relaxed text-muted">
        {t('pages-settings:sync-permissions-section.defaults-for-every-device-changing-a-switch-resets-per-dev')}
      </p>
      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-caption text-danger"
        >
          <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="mt-4 overflow-hidden rounded-xl border border-line/70">
        <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 bg-paper-deep px-3 py-2 text-caption font-semibold text-muted">
          <span>{t('pages-devices:peer-list.content-type')}</span>
          <span>{t('pages-settings:sync-permissions-section.allow-sending')}</span>
          <span>{t('pages-settings:sync-permissions-section.allow-receiving')}</span>
        </div>
        {CONTENT_TYPES.map((item, index) => {
          const send = maskAllows(sendMask, item.mask);
          const receive = maskAllows(receiveMask, item.mask);
          const switchClass = (checked: boolean) =>
            cn(
              'rounded-full px-2.5 py-1 text-caption font-semibold transition disabled:opacity-50',
              checked ? 'bg-moss-soft text-moss' : 'bg-paper-deep text-muted',
            );
          return (
            <div
              key={item.key}
              className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2 border-t border-line/60 px-3 py-2.5"
            >
              <p className="text-body font-medium text-ink-soft">{t(item.label)}</p>
              <button
                type="button"
                role="switch"
                aria-checked={send}
                aria-label={t('pages-settings:sync-permissions-section.allow-sending-content-type', {
                  0: t(item.label),
                })}
                className={switchClass(send)}
                disabled={busy !== null}
                onClick={() => void toggle('send', index, item.mask)}
              >
                {busy === `send:${index}` ? '…' : send ? t('pages-devices:peer-list.allow') : t('common:close')}
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={receive}
                aria-label={t('pages-settings:sync-permissions-section.allow-receiving-content-type', {
                  0: t(item.label),
                })}
                className={switchClass(receive)}
                disabled={busy !== null}
                onClick={() => void toggle('recv', index, item.mask)}
              >
                {busy === `recv:${index}` ? '…' : receive ? t('pages-devices:peer-list.allow') : t('common:close')}
              </button>
            </div>
          );
        })}
      </div>
      <p role="status" className="mt-3 text-caption leading-relaxed text-faint">
        {saved
          ? t('pages-settings:sync-permissions-section.saved')
          : t('pages-settings:sync-permissions-section.per-device-direction-switches-stay-in-place')}
      </p>
    </section>
  );
}
