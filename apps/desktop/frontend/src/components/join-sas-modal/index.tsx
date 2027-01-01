import { AlertModal } from '@/components/alert-modal';

import '@/i18n';
import { useTranslation } from 'react-i18next';

/**
 * In-app confirmation of the pairing SAS for the candidate (joining) device.
 * The global pairing prompt host renders it on every page, so no
 * platform-dependent native message box is involved.
 */
export function JoinSasModal({
  sas,
  inviterName,
  viaInvitation = false,
  busy,
  onAnswer,
}: {
  sas: string | null;
  inviterName?: string | null;
  viaInvitation?: boolean;
  busy: boolean;
  onAnswer: (accept: boolean) => void;
}) {
  const { t } = useTranslation();
  const inviter = inviterName?.trim();
  return (
    <AlertModal
      open={sas !== null}
      title={t('components:join-sas-dialog.check-the-code-on-the-other-device')}
      description={
        inviter
          ? viaInvitation
            ? t('components:join-sas-dialog.has-invited-this-computer-to-pair-over-lan-make-sure-the-6-digit', {
                0: inviter,
              })
            : t('components:join-sas-dialog.join-the-device-network-for-make-sure-the-6-digit-number-shown-o', {
                0: inviter,
              })
          : t('components:join-sas-dialog.this-computer-is-joining-the-device-network-make-sure-the-phones')
      }
      dismissible={false}
      confirmLabel={t('components:join-sas-dialog.codes-match')}
      cancelLabel={t('components:join-sas-dialog.mismatch-cancel')}
      busy={busy}
      onCancel={() => onAnswer(false)}
      onConfirm={() => onAnswer(true)}
    >
      {sas !== null && (
        <div className="mt-5 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
          <p className="text-caption font-semibold uppercase tracking-[0.2em] text-faint">
            {t('components:join-sas-dialog.n-6-digit-code')}
          </p>
          <p
            aria-label={t('common:n-6-digit-code', { 0: sas })}
            className="mt-2 pl-[0.26em] font-mono text-hero font-semibold leading-none tracking-[0.26em] text-vermilion"
          >
            {sas}
          </p>
        </div>
      )}
    </AlertModal>
  );
}
