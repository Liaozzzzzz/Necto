import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertModal } from '@/components/alert-modal';
import { JoinSasModal } from '@/components/join-sas-modal';
import { desktop, errorText } from '@/lib/bridge';
import { shortDeviceId } from '@/lib/format';
import { pairingSasKey } from '@/lib/pairing';
import type { DesktopPairRequest, DesktopPairingPending, ToastTone } from '@/lib/types';
import { t } from '@/i18n';

export interface JoinSasPrompt {
  sas: string;
  inviterName: string | null;
  viaInvitation: boolean;
}

/**
 * Pairing prompts are app-level: the runtime can receive a pair request, a
 * pending SAS or a join-SAS event while any page is mounted. Keeping the
 * pollers and event listener here means every page gets the same dialog
 * instead of only the devices page.
 */
export interface PairingPrompts {
  /** Candidates waiting for this device to compare their SAS. */
  pending: DesktopPairingPending[];
  /** The candidate whose SAS is the current prompt; null after acknowledgement. */
  activeSas: DesktopPairingPending | null;
  acknowledgeSas: () => void;
  reviewSas: () => void;
  clearAcknowledgedSas: () => void;
  /** Incoming LAN pair requests waiting for local approval. */
  pairRequests: DesktopPairRequest[];
  pairRequestBusy: boolean;
  answerPairRequest: (accept: boolean) => void;
  /** The code this device compares while it joins another device network. */
  joinSas: JoinSasPrompt | null;
  joinConfirmBusy: boolean;
  answerJoinSas: (accept: boolean) => void;
  /**
   * Only changes the join dialog's copy. The caller sets it just before
   * starting a LAN-invitation join and clears it afterwards.
   */
  setJoinViaInvitation: (value: boolean) => void;
}

const PairingPromptsContext = createContext<PairingPrompts | null>(null);

export function usePairingPrompts(): PairingPrompts {
  const value = useContext(PairingPromptsContext);
  if (!value) throw new Error('usePairingPrompts must be used inside PairingPromptsProvider');
  return value;
}

export function PairingPromptsProvider({
  showToast,
  children,
}: PropsWithChildren<{ showToast: (message: string, tone?: ToastTone) => void }>) {
  const prompts = usePairingPromptsState(showToast);
  return (
    <PairingPromptsContext.Provider value={prompts}>
      {children}
      <PairingPromptsDialogs prompts={prompts} />
    </PairingPromptsContext.Provider>
  );
}

function usePairingPromptsState(showToast: (message: string, tone?: ToastTone) => void): PairingPrompts {
  const [pending, setPending] = useState<DesktopPairingPending[]>([]);
  const [acknowledgedSas, setAcknowledgedSas] = useState<string[]>([]);
  const [pairRequests, setPairRequests] = useState<DesktopPairRequest[]>([]);
  const [pairRequestBusy, setPairRequestBusy] = useState(false);
  const [joinSas, setJoinSas] = useState<JoinSasPrompt | null>(null);
  const [joinConfirmBusy, setJoinConfirmBusy] = useState(false);
  const joinViaInvitation = useRef(false);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const next = await desktop.pendingPairRequests();
        if (!stopped) setPairRequests(next);
      } catch {
        // A transient runtime error must not leave a stale approval prompt.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const next = await desktop.pendingPairings();
        if (!stopped) setPending(next);
      } catch {
        // Keep the last known pending list; the next poll can recover.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    setAcknowledgedSas((current) => {
      if (current.length === 0) return current;
      const live = current.filter((key) => pending.some((item) => pairingSasKey(item) === key));
      return live.length === current.length ? current : live;
    });
  }, [pending]);

  useEffect(() => {
    return desktop.onPairingJoinSas((sas, inviterName) => {
      setJoinConfirmBusy(false);
      setJoinSas({ sas, inviterName: inviterName ?? null, viaInvitation: joinViaInvitation.current });
    });
  }, []);

  const activeSas = pending.find((item) => !acknowledgedSas.includes(pairingSasKey(item))) ?? null;

  const acknowledgeSas = useCallback(() => {
    if (!activeSas) return;
    const key = pairingSasKey(activeSas);
    setAcknowledgedSas((keys) => (keys.includes(key) ? keys : [...keys, key]));
  }, [activeSas]);

  const reviewSas = useCallback(() => {
    const first = pending[0];
    if (!first) return;
    setAcknowledgedSas((keys) => keys.filter((key) => key !== pairingSasKey(first)));
  }, [pending]);

  const clearAcknowledgedSas = useCallback(() => setAcknowledgedSas([]), []);

  const setJoinViaInvitation = useCallback((value: boolean) => {
    joinViaInvitation.current = value;
  }, []);

  const answerJoinSas = useCallback(
    async (accept: boolean) => {
      if (joinConfirmBusy) return;
      setJoinConfirmBusy(true);
      setJoinSas(null);
      try {
        await desktop.answerPairingConfirmation(accept);
      } catch (caught) {
        showToast(errorText(caught), 'danger');
      } finally {
        setJoinConfirmBusy(false);
      }
    },
    [joinConfirmBusy, showToast],
  );

  const answerPairRequest = useCallback(
    async (accept: boolean) => {
      const request = pairRequests[0];
      if (!request || pairRequestBusy) return;
      setPairRequestBusy(true);
      try {
        await desktop.answerPairRequest(request.device_id, accept);
        setPairRequests((current) => current.filter((item) => item.device_id !== request.device_id));
        showToast(
          accept
            ? t('pages-devices-page:allowed-the-pairing-request-from', {
                0: request.name || shortDeviceId(request.device_id),
              })
            : t('pages-devices-page:pairing-request-declined'),
          accept ? 'success' : 'info',
        );
      } catch (caught) {
        showToast(errorText(caught), 'danger');
      } finally {
        setPairRequestBusy(false);
      }
    },
    [pairRequestBusy, pairRequests, showToast],
  );

  return {
    pending,
    activeSas,
    acknowledgeSas,
    reviewSas,
    clearAcknowledgedSas,
    pairRequests,
    pairRequestBusy,
    answerPairRequest: (accept) => void answerPairRequest(accept),
    joinSas,
    joinConfirmBusy,
    answerJoinSas: (accept) => void answerJoinSas(accept),
    setJoinViaInvitation,
  };
}

function PairingPromptsDialogs({ prompts }: { prompts: PairingPrompts }) {
  const { t } = useTranslation();
  const request = prompts.pairRequests[0];
  const activeSas = prompts.activeSas;
  return (
    <>
      <JoinSasModal
        sas={prompts.joinSas?.sas ?? null}
        inviterName={prompts.joinSas?.inviterName ?? null}
        viaInvitation={prompts.joinSas?.viaInvitation ?? false}
        busy={prompts.joinConfirmBusy}
        onAnswer={prompts.answerJoinSas}
      />

      <AlertModal
        open={prompts.pairRequests.length > 0}
        title={t('pages-devices:pair-dialogs.allow-this-device-to-start-pairing')}
        description={
          request
            ? t('pages-devices:pair-dialogs.wants-to-pair-with-you-over-lan-confirm-that-the-device-id-below', {
                0: request.name || t('common:unnamed-device'),
              })
            : undefined
        }
        confirmLabel={t('pages-devices:pair-dialogs.allow-pairing')}
        cancelLabel={t('pages-devices:pair-dialogs.decline')}
        busy={prompts.pairRequestBusy}
        dismissible={false}
        onConfirm={() => prompts.answerPairRequest(true)}
        onCancel={() => prompts.answerPairRequest(false)}
      >
        {request && (
          <div className="mt-4 rounded-xl border border-line bg-paper px-3 py-2.5 text-center">
            <p className="text-caption font-semibold uppercase tracking-[0.18em] text-faint">{t('common:device-id')}</p>
            <p className="mt-1 break-all font-mono text-caption text-ink-soft">{request.device_id}</p>
          </div>
        )}
      </AlertModal>

      <AlertModal
        open={activeSas !== null}
        title={t('pages-devices:pair-dialogs.verify-the-code-shown-on-the-new-device')}
        description={
          activeSas
            ? t('pages-devices:pair-dialogs.new-device-wants-to-join-this-device-network-make-sure-the-6-dig', {
                0: shortDeviceId(activeSas.device_id),
              })
            : undefined
        }
        dismissible={false}
        onConfirm={prompts.acknowledgeSas}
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
    </>
  );
}
