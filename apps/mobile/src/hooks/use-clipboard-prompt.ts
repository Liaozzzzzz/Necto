import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative, type ClipboardRead} from '@/services/native';
import {
  clipboardSyncCandidate,
  type ClipboardSyncCandidate,
} from '@/services/clipboard-prompt';
import {detectClipboardSensitivity} from '@/services/clipboard-choice';
import {
  loadDismissedClipboardSignatures,
  rememberDismissedClipboard,
} from '@/services/clipboard-dismissals';
import type {RuntimeSnapshot} from '@/services/runtime';
import {errorText} from '@/utils';

export interface ClipboardPrompt {
  candidate: ClipboardSyncCandidate | null;
  syncing: boolean;
  error: string | null;
  sync: () => Promise<void>;
  dismiss: () => void;
}

/**
 * Foreground clipboard offer used by the connected shell. Android 10+ blocks
 * background clipboard reads, so re-check whenever the app becomes active and
 * only present content that is not already in history or dismissed.
 */
export function useClipboardPrompt(
  snapshot: RuntimeSnapshot,
  onSynced?: () => void,
  options?: {skipInitial?: boolean},
): ClipboardPrompt {
  const [candidate, setCandidate] = useState<ClipboardSyncCandidate | null>(
    null,
  );
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;
  const checkSeq = useRef(0);
  const syncingRef = useRef(false);
  const dismissedRef = useRef<Set<string> | null>(null);
  // Pairing mounts the connected shell for the first time. Do not interrupt
  // that first home screen with a clipboard-share offer. Returning from the
  // QR scanner can also emit a stray "active" event without a background
  // transition; keep suppressing until the user has really left the app and
  // come back.
  const skipInitialRef = useRef(
    options?.skipInitial ?? snapshot.pairingOutcome?.tone === 'success',
  );
  const suppressActiveRef = useRef(skipInitialRef.current);
  const sawBackgroundRef = useRef(false);

  const checkClipboard = useCallback(async () => {
    const seq = ++checkSeq.current;
    const current = snapshotRef.current;
    if (
      current.phase === 'paused' ||
      current.phase === 'loading' ||
      syncingRef.current
    ) {
      return;
    }
    const native = nectoNative;
    if (!native || typeof native.readClipboard !== 'function') return;
    let dismissed = dismissedRef.current;
    if (!dismissed) {
      dismissed = await loadDismissedClipboardSignatures();
      if (seq !== checkSeq.current) return;
      dismissedRef.current = dismissed;
    }
    let clip: ClipboardRead | null;
    try {
      clip = await native.readClipboard();
    } catch {
      // Not focused yet, or a transient native failure. The next foreground
      // transition retries instead of interrupting the page with an error.
      return;
    }
    if (seq !== checkSeq.current) return;
    if (!clip) return;
    if (!current.paired) {
      // No access group yet: keep the local-first clipboard history working
      // without presenting a "send to devices" dialog.
      await runtime.captureLocalClipboardSnapshot(clip);
      return;
    }
    if (current.revoked) return;
    if (detectClipboardSensitivity(clip).sensitive) {
      // Sensitive heuristics default to local-only. Store the row for an
      // explicit "confirm send" from its detail page instead of offering the
      // normal one-tap sync prompt.
      await runtime.captureLocalClipboardSnapshot(clip);
      return;
    }
    setError(null);
    setCandidate(
      clipboardSyncCandidate(clip, snapshotRef.current.history, dismissed),
    );
  }, []);

  useEffect(() => {
    if (!skipInitialRef.current) void checkClipboard();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        // A camera activity closing can deliver "active" without a matching
        // background event while this hook was mounted. Do not offer the
        // clipboard until a real background -> active round trip has happened.
        if (suppressActiveRef.current && !sawBackgroundRef.current) return;
        suppressActiveRef.current = false;
        sawBackgroundRef.current = false;
        void checkClipboard();
      } else {
        sawBackgroundRef.current = true;
        // Ignore a read that started before the app lost focus.
        checkSeq.current += 1;
      }
    });
    return () => {
      subscription.remove();
      checkSeq.current += 1;
    };
  }, [checkClipboard]);

  useEffect(() => {
    if (!snapshot.paired || snapshot.revoked || snapshot.phase === 'paused') {
      setCandidate(null);
      setError(null);
    }
  }, [snapshot.paired, snapshot.revoked, snapshot.phase]);

  useEffect(() => {
    if (!candidate) return;
    // Another path may sync this content while the dialog is open (for
    // example a pending quick-tile share). Close the offer once it appears
    // in history instead of presenting a duplicate.
    if (clipboardSyncCandidate(candidate.clip, snapshot.history)) return;
    setCandidate(null);
    setError(null);
  }, [candidate, snapshot.history]);

  const sync = async () => {
    const current = candidate;
    if (!current || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setError(null);
    try {
      await runtime.sendClipboardSnapshot(current.clip);
      setCandidate(null);
      onSyncedRef.current?.();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  };

  const dismiss = () => {
    if (syncingRef.current) return;
    if (candidate) {
      const dismissed = dismissedRef.current ?? new Set<string>();
      dismissed.add(candidate.signature);
      dismissedRef.current = dismissed;
      void rememberDismissedClipboard(candidate.signature).catch(
        () => undefined,
      );
    }
    setCandidate(null);
    setError(null);
  };

  return {candidate, syncing, error, sync, dismiss};
}
