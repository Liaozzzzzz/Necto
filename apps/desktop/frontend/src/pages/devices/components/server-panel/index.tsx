import { shortDeviceId } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopInvitation, DesktopPairingPending, DesktopStatus } from '@/lib/types';
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from '@/lib/ui';
import { Icon } from '@/components/icon';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export interface ServerPanelProps {
  status: DesktopStatus;
  serverOnline: boolean;
  hasSharedGroup: boolean;
  serverStateLabel: string;
  serverPeerCount: number;
  uri: string;
  onUriChange: (value: string) => void;
  joining: boolean;
  onJoin: () => void;
  invite: DesktopInvitation | null;
  inviteScope: 'server' | 'local' | null;
  inviteBusy: boolean;
  onInvite: () => void;
  onCopyInvite: () => void;
  remaining: number;
  remainingMinutes: number;
  remainingSeconds: number;
  pending: DesktopPairingPending[];
  activeSas: DesktopPairingPending | null;
  onReviewSas: () => void;
  securityBusy: boolean;
  onRotate: () => void;
  onLeaveShared: () => void;
}

/** 服务器远程接入：状态行、加入/退出、密钥轮换、生成配对码。 */
export function ServerPanel({
  status,
  serverOnline,
  hasSharedGroup,
  serverStateLabel,
  serverPeerCount,
  uri,
  onUriChange,
  joining,
  onJoin,
  invite,
  inviteScope,
  inviteBusy,
  onInvite,
  onCopyInvite,
  remaining,
  remainingMinutes,
  remainingSeconds,
  pending,
  activeSas,
  onReviewSas,
  securityBusy,
  onRotate,
  onLeaveShared,
}: ServerPanelProps) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, 'p-6')}>
      <p className={eyebrow}>{t('pages-devices:server-panel.remote-server-remote-access')}</p>
      <h2 className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
        {t('common:server-remote-access')}
      </h2>
      <dl className="mt-5 space-y-3">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
          <dt className="text-muted">{t('common:server-address')}</dt>
          <dd className="max-w-[240px] truncate font-mono text-caption text-ink" title={status.hub_url || undefined}>
            {hasSharedGroup ? status.hub_url || '—' : t('common:not-connected')}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
          <dt className="text-muted">{t('pages-devices:server-panel.server-access')}</dt>
          <dd className={cn('inline-flex items-center gap-1.5 font-medium', serverOnline ? 'text-moss' : 'text-faint')}>
            <span className={cn('size-1.5 rounded-full', serverOnline ? 'bg-moss' : 'bg-faint')} />
            {serverStateLabel}
          </dd>
        </div>
        {hasSharedGroup && (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
            <dt className="text-muted">{t('pages-devices:server-panel.server-key')}</dt>
            <dd className="font-medium text-ink-soft">
              {t('pages-devices:server-panel.version')} {status.epoch} {t('pages-devices:server-panel.version-suffix')}
            </dd>
          </div>
        )}
        <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
          <dt className="text-muted">{t('pages-devices:server-panel.joined-devices')}</dt>
          <dd className="font-medium text-ink">
            {serverPeerCount} {t('common:unit-devices')}
          </dd>
        </div>
      </dl>
      {(status.revoked || status.server_access_state === 'revoked') && !hasSharedGroup && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-caption leading-relaxed text-danger"
        >
          <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
          <span>
            {t('pages-devices:server-panel.server-access-has-been-removed-local-use-and-other-connections-a')}
          </span>
        </div>
      )}
      {hasSharedGroup && status.sync_note && (
        <p className="mt-4 text-caption leading-relaxed text-faint">{status.sync_note}</p>
      )}
      {!hasSharedGroup && (
        <div className="mt-4 border-t border-line/60 pt-4">
          <p className="text-caption font-semibold text-ink-soft">
            {t('pages-devices:server-panel.join-server-device-network')}
          </p>
          <p className="mt-1 text-caption leading-relaxed text-muted">
            {t('pages-devices:server-panel.this-is-the-second-way-to-connect-a-device-use-a-pairing-code-ge')}
          </p>
          <label htmlFor="connect-server-uri" className="mt-3 block text-xs font-semibold text-ink-soft">
            {t('pages-devices:server-panel.server-pairing-code')}
          </label>
          <textarea
            id="connect-server-uri"
            value={uri}
            onChange={(event) => onUriChange(event.target.value)}
            placeholder={t('pages-devices:server-panel.paste-server-pairing-code')}
            className={cn(inputClass, 'mt-2 min-h-[88px] resize-y font-mono text-caption leading-[1.7]')}
            disabled={joining}
            spellCheck={false}
            autoComplete="off"
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className={buttonPrimary} onClick={onJoin} disabled={joining || !uri.trim()}>
              <Icon name={joining ? 'spinner' : 'shield'} size={15} className={joining ? 'animate-spin' : ''} />
              {joining
                ? t('pages-devices:server-panel.joining')
                : t('pages-devices:server-panel.connect-to-server-device-network')}
            </button>
            <span className="text-caption text-muted">
              {t('pages-devices:server-panel.ask-the-other-device-for-a-server-pairing-code')}
            </span>
          </div>
        </div>
      )}
      {hasSharedGroup && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line/60 pt-4">
          <button type="button" className={buttonSecondary} onClick={onLeaveShared}>
            {t('pages-devices:server-panel.leave-server-device-network')}
          </button>
          <span className="text-caption text-muted">
            {t('pages-devices:server-panel.leave-first-to-join-another-server-device-network-direct-lan-con')}
          </span>
        </div>
      )}
      {hasSharedGroup && (
        <div className="mt-4 border-t border-line/60 pt-4" aria-labelledby="pair-invite-title">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-[460px]">
              <h3 id="pair-invite-title" className="text-body font-semibold text-ink-soft">
                {t('pages-devices:server-panel.server-device-management')}
              </h3>
              <p className="mt-1.5 text-caption leading-relaxed text-muted">
                {t('pages-devices:server-panel.generate-a-server-pairing-code-for-another-device-to-scan-or-pas')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={buttonSecondary}
                disabled={!serverOnline || securityBusy}
                onClick={onRotate}
              >
                <Icon name="refresh" size={13} />
                {t('pages-devices:server-panel.update-key')}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                onClick={onInvite}
                disabled={inviteBusy || !serverOnline}
              >
                <Icon name={inviteBusy ? 'spinner' : 'spark'} size={15} className={inviteBusy ? 'animate-spin' : ''} />
                {invite && inviteScope === 'server'
                  ? t('pages-devices:server-panel.regenerate')
                  : t('pages-devices:server-panel.generate-pairing-code')}
              </button>
            </div>
          </div>
          {!serverOnline && (
            <p className="mt-3 text-caption text-muted">
              {t('pages-devices:server-panel.connect-to-a-server-to-generate-a-server-invitation-local-use-is')}
            </p>
          )}

          {invite && inviteScope === 'server' && (
            <div className="mt-4 rounded-2xl border border-line/80 bg-paper p-4">
              {remaining > 0 && invite.qr_data_url && (
                <div className="mb-4 flex justify-center">
                  <img
                    src={invite.qr_data_url}
                    alt={t('pages-devices:server-panel.pairing-qr-code')}
                    className="size-[240px] rounded-2xl border border-line bg-white p-3"
                  />
                </div>
              )}
              <div className="mb-2 flex items-center justify-center gap-3">
                <span className={cn('text-caption font-medium', remaining > 0 ? 'text-muted' : 'text-danger')}>
                  {remaining > 0
                    ? t('common:expires-in', { 0: remainingMinutes, 1: remainingSeconds.toString().padStart(2, '0') })
                    : t('pages-devices:server-panel.no-longer-valid-generate-a-new-one')}
                </span>
              </div>
              <p className="mt-2 text-caption leading-relaxed text-muted" role="status">
                {pending.length > 0 ? (
                  <>
                    {pending.length === 1 ? (
                      <>
                        {t('pages-devices:server-panel.new-device')}{' '}
                        <span className="font-mono">{shortDeviceId(pending[0].device_id)}</span>{' '}
                        {t('pages-devices:server-panel.pairing-verify-the-6-digit-code')}
                      </>
                    ) : (
                      t('pages-devices:server-panel.new-devices-are-pairing-verify-the-6-digit-code-on-each-one', {
                        count: pending.length,
                        0: pending.length,
                      })
                    )}
                    {!activeSas && (
                      <button
                        type="button"
                        className="ml-1.5 font-medium text-vermilion underline decoration-dotted underline-offset-2 hover:text-vermilion-dark"
                        onClick={onReviewSas}
                      >
                        {t('pages-devices:server-panel.view-code')}
                      </button>
                    )}
                  </>
                ) : (
                  t('pages-devices:server-panel.waiting-for-a-new-device-to-connect-with-a-pairing-code')
                )}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" className={buttonPrimary} onClick={onCopyInvite} disabled={remaining <= 0}>
                  <Icon name="copy" size={15} /> {t('pages-devices:server-panel.copy-pairing-code')}
                </button>
                <span className="text-caption text-muted">
                  {t('pages-devices:server-panel.paste-and-confirm-on-the-new-device')}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
