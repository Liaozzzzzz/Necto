import { useEffect, useId, useState } from 'react';
import { shortDeviceId } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopInvitation, DesktopPairingPending, DesktopStatus } from '@/lib/types';
import { eyebrow, inputClass } from '@/lib/ui';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Divider } from '@/components/divider';
import { Empty } from '@/components/empty';
import { Modal } from '@/components/modal';
import { Tag } from '@/components/tag';
import { Tooltip } from '@/components/tooltip';

import '@/i18n';
import { useTranslation } from 'react-i18next';

function InfoHint({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip title={title} placement="bottom">
      <Button
        variant="text"
        size="sm"
        iconOnly
        icon="info"
        aria-label={t('common:more-info')}
        title={t('common:more-info')}
      />
    </Tooltip>
  );
}

export interface ServerPanelProps {
  status: DesktopStatus;
  serverOnline: boolean;
  hasSharedGroup: boolean;
  serverStateLabel: string;
  serverPeerCount: number;
  uri: string;
  onUriChange: (value: string) => void;
  joining: boolean;
  onJoin: () => void | Promise<boolean | void>;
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
  const revoked = status.revoked || status.server_access_state === 'revoked';
  const [joinOpen, setJoinOpen] = useState(false);
  const joinTitleId = useId();

  useEffect(() => {
    if (hasSharedGroup) setJoinOpen(false);
  }, [hasSharedGroup]);

  async function submitJoin() {
    const joined = await onJoin();
    if (joined !== false) setJoinOpen(false);
  }

  return (
    <>
      <Card
        eyebrow={t('pages-devices:server-panel.remote-server-remote-access')}
        title={t('common:server-remote-access')}
      >
        <div className={cn(hasSharedGroup && 'grid items-start gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]')}>
          <div className="min-w-0">
            {hasSharedGroup ? (
              <dl className="space-y-3">
                <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
                  <dt className="text-muted">{t('common:server-address')}</dt>
                  <dd
                    className="max-w-[240px] truncate font-mono text-caption text-ink"
                    title={status.hub_url || undefined}
                  >
                    {hasSharedGroup ? status.hub_url || '—' : t('common:not-connected')}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
                  <dt className="text-muted">{t('pages-devices:server-panel.server-access')}</dt>
                  <dd>
                    <Tag dot tone={serverOnline ? 'success' : 'neutral'}>
                      {serverStateLabel}
                    </Tag>
                  </dd>
                </div>
                {hasSharedGroup && (
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-body">
                    <dt className="text-muted">{t('pages-devices:server-panel.server-key')}</dt>
                    <dd className="font-medium text-ink-soft">
                      {t('pages-devices:server-panel.version')} {status.epoch}{' '}
                      {t('pages-devices:server-panel.version-suffix')}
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
            ) : (
              <Empty
                data-testid="server-empty"
                role={revoked ? 'alert' : undefined}
                illustration="link"
                title={revoked ? t('pages-devices-page:removed') : serverStateLabel}
                description={
                  revoked
                    ? t('pages-devices:server-panel.server-access-has-been-removed-local-use-and-other-connections-a')
                    : t('pages-devices:server-panel.not-connected-description')
                }
              >
                <Button variant="primary" icon="plus" onClick={() => setJoinOpen(true)}>
                  {t('pages-devices:server-panel.join-server-device-network')}
                </Button>
              </Empty>
            )}
            {hasSharedGroup && status.sync_note && (
              <p className="mt-4 text-caption leading-relaxed text-faint">{status.sync_note}</p>
            )}
          </div>
          <div className="min-w-0 space-y-4">
            {hasSharedGroup && (
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={onLeaveShared}>{t('pages-devices:server-panel.leave-server-device-network')}</Button>
                <InfoHint
                  title={t(
                    'pages-devices:server-panel.leave-first-to-join-another-server-device-network-direct-lan-con',
                  )}
                />
              </div>
            )}
            {hasSharedGroup ? <Divider spacing="none" /> : null}
            {hasSharedGroup && (
              <div aria-labelledby="pair-invite-title">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-center gap-1.5">
                    <h3 id="pair-invite-title" className="text-body font-semibold text-ink-soft">
                      {t('pages-devices:server-panel.server-device-management')}
                    </h3>
                    <InfoHint
                      title={t(
                        'pages-devices:server-panel.generate-a-server-pairing-code-for-another-device-to-scan-or-pas',
                      )}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button icon="refresh" disabled={!serverOnline || securityBusy} onClick={onRotate}>
                      {t('pages-devices:server-panel.update-key')}
                    </Button>
                    <Button icon="spark" loading={inviteBusy} onClick={onInvite} disabled={!serverOnline}>
                      {invite && inviteScope === 'server'
                        ? t('pages-devices:server-panel.regenerate')
                        : t('pages-devices:server-panel.generate-pairing-code')}
                    </Button>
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
                          ? t('common:expires-in', {
                              0: remainingMinutes,
                              1: remainingSeconds.toString().padStart(2, '0'),
                            })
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
                            t(
                              'pages-devices:server-panel.new-devices-are-pairing-verify-the-6-digit-code-on-each-one',
                              {
                                count: pending.length,
                                0: pending.length,
                              },
                            )
                          )}
                          {!activeSas && (
                            <Button variant="link" size="sm" className="ml-1.5" onClick={onReviewSas}>
                              {t('pages-devices:server-panel.view-code')}
                            </Button>
                          )}
                        </>
                      ) : (
                        t('pages-devices:server-panel.waiting-for-a-new-device-to-connect-with-a-pairing-code')
                      )}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <Button variant="primary" icon="copy" onClick={onCopyInvite} disabled={remaining <= 0}>
                        {t('pages-devices:server-panel.copy-pairing-code')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>
      <Modal
        open={joinOpen}
        labelledBy={joinTitleId}
        dismissible={!joining}
        onDismiss={() => setJoinOpen(false)}
        panelClassName="max-w-[560px] p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className={eyebrow}>{t('pages-devices:server-panel.remote-server-remote-access')}</p>
            <h2 id={joinTitleId} className="mt-1 font-display text-title font-semibold text-ink">
              {t('pages-devices:server-panel.join-server-device-network')}
            </h2>
          </div>
          <Button
            variant="text"
            iconOnly
            icon="close"
            aria-label={t('common:close')}
            title={t('common:close')}
            disabled={joining}
            onClick={() => setJoinOpen(false)}
          />
        </div>
        <p className="mt-2 text-caption leading-relaxed text-muted">
          {t('pages-devices:server-panel.this-is-the-second-way-to-connect-a-device-use-a-pairing-code-ge')}{' '}
          {t('pages-devices:server-panel.ask-the-other-device-for-a-server-pairing-code')}
        </p>
        <label htmlFor="connect-server-uri" className="mt-4 block text-xs font-semibold text-ink-soft">
          {t('pages-devices:server-panel.server-pairing-code')}
        </label>
        <textarea
          id="connect-server-uri"
          value={uri}
          onChange={(event) => onUriChange(event.target.value)}
          placeholder={t('pages-devices:server-panel.paste-server-pairing-code')}
          className={cn(inputClass, 'mt-2 min-h-[120px] resize-y font-mono text-caption leading-[1.7]')}
          disabled={joining}
          spellCheck={false}
          autoComplete="off"
        />
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button disabled={joining} onClick={() => setJoinOpen(false)}>
            {t('common:close')}
          </Button>
          <Button
            variant="primary"
            icon="shield"
            loading={joining}
            onClick={() => void submitJoin()}
            disabled={!uri.trim()}
          >
            {joining
              ? t('pages-devices:server-panel.joining')
              : t('pages-devices:server-panel.connect-to-server-device-network')}
          </Button>
        </div>
      </Modal>
    </>
  );
}
