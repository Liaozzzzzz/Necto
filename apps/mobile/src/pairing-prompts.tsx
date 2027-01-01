import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { PairingPeerInfo } from '@necto/core-ts';
import { PairRequestDialog, SasDialog } from '@/components';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import type { RuntimeSnapshot } from '@/services/runtime';
import { hexOf } from '@/utils';

interface LocalJoinPrompt {
  sas: string;
  inviterName?: string;
  inviterId?: string;
  viaInvitation: boolean;
  resolve: (accept: boolean) => void;
}

export interface PairingPrompts {
  /**
   * The last invitation SAS the user acknowledged. Pages compare it with
   * snapshot.pairingSas to decide whether their "view code" action is due.
   */
  acknowledgedSas: string | null;
  /** Re-open the invitation SAS dialog after an acknowledgement. */
  reviewSas: () => void;
  /**
   * Show the global join-SAS prompt for a pairing a page is currently running.
   * Resolves only after the user compares the code, and keeps the prompt
   * alive if the page that started pairing unmounts.
   */
  requestJoinSas: (
    sas: string,
    peer?: PairingPeerInfo | null,
    options?: { viaInvitation?: boolean },
  ) => Promise<boolean>;
}

const fallbackPrompts: PairingPrompts = {
  acknowledgedSas: null,
  reviewSas: () => undefined,
  requestJoinSas: () => Promise.resolve(false),
};

const PairingPromptsContext = createContext<PairingPrompts>(fallbackPrompts);

export function usePairingPrompts(): PairingPrompts {
  return useContext(PairingPromptsContext);
}

/**
 * App-level pairing prompt host. Runtime snapshot pairing events (an invite
 * SAS, an invitation pushed over LAN, an incoming pair request) and SAS
 * prompts started by a page all render here, above the navigator, so the
 * dialog is the same no matter which page is visible.
 */
export function PairingPromptsProvider({
  snapshot,
  children,
}: {
  snapshot: RuntimeSnapshot;
  children?: React.ReactNode;
}) {
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
  const [localJoin, setLocalJoin] = useState<LocalJoinPrompt | null>(null);
  const localJoinRef = useRef<LocalJoinPrompt | null>(null);

  // A finished candidate must not suppress a later prompt that happens to use
  // the same six digits (or the same invite retrying).
  useEffect(() => {
    if (snapshot.pairingSas === null && acknowledgedSas !== null) setAcknowledgedSas(null);
  }, [snapshot.pairingSas, acknowledgedSas]);

  useEffect(
    () => () => {
      const pending = localJoinRef.current;
      if (!pending) return;
      localJoinRef.current = null;
      pending.resolve(false);
    },
    [],
  );

  const requestJoinSas = useCallback(
    (sas: string, peer?: PairingPeerInfo | null, options?: { viaInvitation?: boolean }) =>
      new Promise<boolean>((resolve) => {
        if (localJoinRef.current) {
          // Fail closed: a second concurrent join prompt must not overwrite
          // the first one and leave its pairing waiting forever.
          resolve(false);
          return;
        }
        const prompt: LocalJoinPrompt = {
          sas,
          inviterName: peer?.name,
          inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
          viaInvitation: options?.viaInvitation === true,
          resolve,
        };
        localJoinRef.current = prompt;
        setLocalJoin(prompt);
      }),
    [],
  );

  const answerLocalJoin = useCallback((accept: boolean) => {
    const prompt = localJoinRef.current;
    if (!prompt) return;
    localJoinRef.current = null;
    setLocalJoin(null);
    prompt.resolve(accept);
  }, []);

  const invitationJoinSas = snapshot.pendingJoinSas ?? null;
  const joinSas = localJoin?.sas ?? invitationJoinSas;
  const joinInviterName = localJoin ? localJoin.inviterName : (snapshot.pendingJoinInviterName ?? undefined);
  const joinInviterId = localJoin ? localJoin.inviterId : (snapshot.pendingJoinInviterId ?? undefined);
  const joinViaInvitation = localJoin ? localJoin.viaInvitation : true;
  const inviteSas = snapshot.pairingSas && snapshot.pairingSas !== acknowledgedSas ? snapshot.pairingSas : null;

  const answerJoinSas = (accept: boolean) => {
    if (localJoinRef.current) answerLocalJoin(accept);
    else runtime.answerPendingJoinSas(accept);
  };

  return (
    <PairingPromptsContext.Provider
      value={{
        acknowledgedSas,
        reviewSas: () => setAcknowledgedSas(null),
        requestJoinSas,
      }}
    >
      {children}
      <SasDialog
        mode="invite"
        sas={inviteSas}
        candidateId={snapshot.pairingCandidateId}
        candidateName={snapshot.pairingCandidateName}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
      <SasDialog
        mode="join"
        sas={joinSas}
        inviterName={joinInviterName ?? null}
        inviterId={joinInviterId ?? null}
        viaInvitation={joinViaInvitation}
        onCancel={() => answerJoinSas(false)}
        onConfirm={() => answerJoinSas(true)}
      />
      <PairRequestDialog
        request={snapshot.lanPairRequest ?? null}
        onAccept={() => runtime.answerLanPairRequest(true)}
        onReject={() => runtime.answerLanPairRequest(false)}
      />
    </PairingPromptsContext.Provider>
  );
}
