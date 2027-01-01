import { shortDeviceId } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopInvitation, DesktopPairRequest, DesktopPairingPending } from '@/lib/types';
import { buttonSecondary } from '@/lib/ui';
import { Icon } from '@/components/icon';
import { ConfirmModal } from '@/components/confirm-modal';
import { AlertModal } from '@/components/alert-modal';
import { JoinSasModal } from '@/pages/devices/components/join-sas-modal';
import type { PendingSecurityAction } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export interface PairDialogsProps {
  /** 本机二维码弹窗 */
  localQrOpen: boolean;
  invite: DesktopInvitation | null;
  inviteScope: 'server' | 'local' | null;
  localInviteBusy: boolean;
  remaining: number;
  remainingMinutes: number;
  remainingSeconds: number;
  activeSas: DesktopPairingPending | null;
  securityAction: PendingSecurityAction | null;
  onCloseLocalQr: () => void;
  onLocalInvite: () => void;
  /** 加入服务器时的 SAS 核对弹窗 */
  joinSas: string | null;
  joinInviterName: string | null;
  joinViaInvitation: boolean;
  joinConfirmBusy: boolean;
  onAnswerJoinSas: (accept: boolean) => void;
  /** 局域网配对请求弹窗 */
  pairRequests: DesktopPairRequest[];
  pairRequestBusy: boolean;
  onAnswerPairRequest: (accept: boolean) => void;
  onAcknowledgeSas: () => void;
  /** 安全操作确认弹窗 */
  securityBusy: boolean;
  epoch: number;
  onConfirmSecurity: () => void;
  onCancelSecurity: () => void;
}

/** 设备与连接页的全部弹窗：本机二维码、SAS 核对、配对请求与安全确认。 */
export function PairDialogs({
  localQrOpen,
  invite,
  inviteScope,
  localInviteBusy,
  remaining,
  remainingMinutes,
  remainingSeconds,
  activeSas,
  securityAction,
  onCloseLocalQr,
  onLocalInvite,
  joinSas,
  joinInviterName,
  joinViaInvitation,
  joinConfirmBusy,
  onAnswerJoinSas,
  pairRequests,
  pairRequestBusy,
  onAnswerPairRequest,
  onAcknowledgeSas,
  securityBusy,
  epoch,
  onConfirmSecurity,
  onCancelSecurity,
}: PairDialogsProps) {
  const { t } = useTranslation();
  return (
    <>
      <AlertModal
        open={localQrOpen && activeSas === null && securityAction === null}
        title={t('common:this-devices-qr-code')}
        description={t('pages-devices:pair-dialogs.on-the-other-device-open-necto-and-select-scan-in-the-upper-righ')}
        confirmLabel={t('common:close')}
        onConfirm={onCloseLocalQr}
      >
        <div className="mt-4 rounded-2xl border border-line/80 bg-paper p-4">
          {/* Fixed-height stage: the generating, QR and expired states all
              share the same footprint, so the dialog never collapses or
              jumps when the code appears. */}
          <div className="flex h-[300px] flex-col items-center justify-center" data-testid="local-qr-stage">
            {invite && inviteScope === 'local' && !localInviteBusy ? (
              <>
                {remaining > 0 ? (
                  <div className="mb-4 flex justify-center">
                    <img
                      src={invite.qr_data_url}
                      alt={t('pages-devices:pair-dialogs.this-devices-pairing-qr-code')}
                      className="size-[240px] rounded-2xl border border-line bg-white p-3"
                    />
                  </div>
                ) : null}
                <p className={cn('text-center text-caption font-medium', remaining > 0 ? 'text-muted' : 'text-danger')}>
                  {remaining > 0
                    ? t('common:expires-in', { 0: remainingMinutes, 1: remainingSeconds.toString().padStart(2, '0') })
                    : t('pages-devices:pair-dialogs.expired-generate-a-new-one')}
                </p>
                {remaining > 0 && (
                  <p className="mt-2 text-center text-caption text-muted" role="status">
                    {t('pages-devices:pair-dialogs.waiting-for-the-other-device-to-scan-the-code')}
                  </p>
                )}
              </>
            ) : (
              <p className="text-center text-caption text-muted" role="status">
                {localInviteBusy
                  ? t('pages-devices:pair-dialogs.generating-this-devices-qr-code')
                  : t('pages-devices:pair-dialogs.click-the-button-below-to-generate-this-devices-qr-code')}
              </p>
            )}
          </div>
          <div className="mt-4 flex justify-center">
            <button type="button" className={buttonSecondary} onClick={onLocalInvite} disabled={localInviteBusy}>
              <Icon
                name={localInviteBusy ? 'spinner' : 'qr'}
                size={15}
                className={localInviteBusy ? 'animate-spin' : ''}
              />
              {localInviteBusy
                ? t('pages-devices:pair-dialogs.generating')
                : invite && inviteScope === 'local'
                  ? t('pages-devices:pair-dialogs.regenerate-this-devices-qr-code')
                  : t('pages-devices:pair-dialogs.generate-this-devices-qr-code')}
            </button>
          </div>
        </div>
      </AlertModal>

      <JoinSasModal
        sas={joinSas}
        inviterName={joinInviterName}
        viaInvitation={joinViaInvitation}
        busy={joinConfirmBusy}
        onAnswer={onAnswerJoinSas}
      />

      <AlertModal
        open={pairRequests.length > 0 && securityAction === null}
        title={t('pages-devices:pair-dialogs.allow-this-device-to-start-pairing')}
        description={
          pairRequests[0]
            ? t('pages-devices:pair-dialogs.wants-to-pair-with-you-over-lan-confirm-that-the-device-id-below', {
                0: pairRequests[0].name || t('common:unnamed-device'),
              })
            : undefined
        }
        confirmLabel={t('pages-devices:pair-dialogs.allow-pairing')}
        cancelLabel={t('pages-devices:pair-dialogs.decline')}
        busy={pairRequestBusy}
        dismissible={false}
        onConfirm={() => onAnswerPairRequest(true)}
        onCancel={() => onAnswerPairRequest(false)}
      >
        {pairRequests[0] && (
          <div className="mt-4 rounded-xl border border-line bg-paper px-3 py-2.5 text-center">
            <p className="text-caption font-semibold uppercase tracking-[0.18em] text-faint">{t('common:device-id')}</p>
            <p className="mt-1 break-all font-mono text-caption text-ink-soft">{pairRequests[0].device_id}</p>
          </div>
        )}
      </AlertModal>

      <AlertModal
        open={activeSas !== null && securityAction === null}
        title={t('pages-devices:pair-dialogs.verify-the-code-shown-on-the-new-device')}
        description={
          activeSas
            ? t('pages-devices:pair-dialogs.new-device-wants-to-join-this-device-network-make-sure-the-6-dig', {
                0: shortDeviceId(activeSas.device_id),
              })
            : undefined
        }
        dismissible={false}
        onConfirm={onAcknowledgeSas}
      >
        {activeSas && (
          <div className="mt-5 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
            <p className="text-caption font-semibold uppercase tracking-[0.2em] text-faint">
              {t('pages-devices:pair-dialogs.one-time-verification-code')}
            </p>
            <p
              aria-label={t('common:n-6-digit-code', { 0: activeSas.sas })}
              className="mt-2 pl-[0.26em] font-mono text-hero font-semibold leading-none tracking-[0.26em] text-vermilion"
            >
              {activeSas.sas}
            </p>
            <p className="mt-3 text-caption text-muted">
              {t('pages-devices:pair-dialogs.the-phone-shows-the-same-numbers-if-they-match-select-confirm')}
            </p>
          </div>
        )}
      </AlertModal>

      <ConfirmModal
        open={securityAction !== null}
        title={
          securityAction?.kind === 'rotate'
            ? t('pages-devices:pair-dialogs.update-the-security-key-now')
            : securityAction?.kind === 'leaveShared'
              ? t('pages-devices:pair-dialogs.leave-the-server-device-network')
              : securityAction?.kind === 'unpairLocal'
                ? t('pages-devices:pair-dialogs.remove-lan-pairing-with', {
                    0: securityAction.device.name || t('common:unnamed-device'),
                  })
                : t('pages-devices:pair-dialogs.remove-server-access-for', {
                    0:
                      securityAction?.kind === 'revoke'
                        ? securityAction.device.name || t('common:unnamed-device')
                        : t('common:unnamed-device'),
                  })
        }
        description={
          securityAction?.kind === 'rotate'
            ? t('pages-devices:pair-dialogs.the-current-key-is-version-confirming-will-generate-version-of-t', {
                0: epoch,
                1: epoch + 1,
              })
            : securityAction?.kind === 'leaveShared'
              ? t('pages-devices:pair-dialogs.after-leaving-this-device-stops-syncing-with-the-current-server')
              : securityAction?.kind === 'unpairLocal'
                ? t('pages-devices:pair-dialogs.unpairing-stops-lan-direct-sync-server-access-stays')
                : t('pages-devices:pair-dialogs.this-device-will-no-longer-sync-this-devices-content-through-the', {
                    0: epoch + 1,
                  })
        }
        confirmLabel={
          securityAction?.kind === 'rotate'
            ? t('pages-devices:pair-dialogs.confirm-update')
            : securityAction?.kind === 'leaveShared'
              ? t('pages-devices:pair-dialogs.leave')
              : securityAction?.kind === 'unpairLocal'
                ? t('pages-devices:pair-dialogs.confirm-unpair')
                : t('pages-devices:pair-dialogs.confirm-removal')
        }
        danger={securityAction?.kind !== 'rotate'}
        busy={securityBusy}
        onConfirm={onConfirmSecurity}
        onCancel={onCancelSecurity}
      />
    </>
  );
}
