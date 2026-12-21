import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative, type ClipboardRead} from '@/services/native';
import {
  clipboardSyncCandidate,
  type ClipboardSyncCandidate,
} from '@/services/clipboard-prompt';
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

  const checkClipboard = useCallback(async () => {
    const seq = ++checkSeq.current;
    const current = snapshotRef.current;
    if (
      !current.paired ||
      current.revoked ||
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
    setError(null);
    setCandidate(
      clipboardSyncCandidate(clip, snapshotRef.current.history, dismissed),
    );
  }, []);

  useEffect(() => {
    void checkClipboard();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void checkClipboard();
      } else {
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
