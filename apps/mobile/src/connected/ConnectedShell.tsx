import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {PairingOutcome, RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {nectoNative, type ClipboardRead} from '../native';
import {
  clipboardSyncCandidate,
  type ClipboardSyncCandidate,
} from '../clipboard_prompt';
import {
  loadDismissedClipboardSignatures,
  rememberDismissedClipboard,
} from '../clipboard_dismissals';
import {ClipboardSyncDialog} from '../ClipboardSyncDialog';
import {C} from '../theme';
import {StatusBadge, errorText, formatBytes} from '../ui';
import {
  CONNECTED_TABS,
  type ConnectedTab,
  type HistorySection,
} from './tabs';
import {OverviewTab} from './OverviewTab';
import {SendTab} from './SendTab';
import {HistoryHubTab} from './HistoryHubTab';
import {DevicesTab} from './DevicesTab';
import {SettingsTab} from './SettingsTab';
import {TabIcon} from './TabIcon';

/**
 * The post-pairing chrome. Wails uses a left sidebar; on a phone the same
 * four areas become a bottom tab bar, one screen at a time.
 */
export function ConnectedShell({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [tab, setTab] = useState<ConnectedTab>('overview');
  const [historySection, setHistorySection] =
    useState<HistorySection>('clipboard');
  const [sendDraft, setSendDraft] = useState('');
  const [toast, setToast] = useState<PairingOutcome | null>(null);
  const [clipboardCandidate, setClipboardCandidate] =
    useState<ClipboardSyncCandidate | null>(null);
  const [clipboardSyncing, setClipboardSyncing] = useState(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const seenOutcome = useRef<number | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const clipboardCheckSeq = useRef(0);
  const clipboardSyncingRef = useRef(false);
  const dismissedClipboardRef = useRef<Set<string> | null>(null);
  const current =
    CONNECTED_TABS.find(item => item.key === tab) ?? CONNECTED_TABS[0];
  const shareTransfer = snapshot.shareTransfer ?? null;
  const sharePercent =
    shareTransfer && shareTransfer.size > 0
      ? Math.max(
          0,
          Math.min(
            100,
            Math.floor(
              (shareTransfer.transferredBytes / shareTransfer.size) * 100,
            ),
          ),
        )
      : 0;
  const awaitingConfirmation = Boolean(shareTransfer?.awaitingConfirmation);

  useEffect(() => {
    scrollRef.current?.scrollTo({y: 0, animated: false});
  }, [tab, historySection]);

  const checkClipboard = useCallback(async () => {
    const seq = ++clipboardCheckSeq.current;
    const currentSnapshot = snapshotRef.current;
    if (
      !currentSnapshot.paired ||
      currentSnapshot.revoked ||
      currentSnapshot.phase === 'paused' ||
      currentSnapshot.phase === 'loading' ||
      clipboardSyncingRef.current
    ) {
      return;
    }
    const native = nectoNative;
    if (!native || typeof native.readClipboard !== 'function') return;
    let dismissed = dismissedClipboardRef.current;
    if (!dismissed) {
      dismissed = await loadDismissedClipboardSignatures();
      if (seq !== clipboardCheckSeq.current) return;
      dismissedClipboardRef.current = dismissed;
    }
    let clip: ClipboardRead | null;
    try {
      clip = await native.readClipboard();
    } catch {
      // Not focused yet, or a transient native failure. The next foreground
      // transition retries instead of interrupting the page with an error.
      return;
    }
    if (seq !== clipboardCheckSeq.current) return;
    setClipboardError(null);
    setClipboardCandidate(
      clipboardSyncCandidate(clip, snapshotRef.current.history, dismissed),
    );
  }, []);

  useEffect(() => {
    // ConnectedShell only mounts in the foreground, so this covers opening an
    // already-paired app. Android 10+ permits clipboard reads only while the
    // app is focused; returning from the background re-runs the same check.
    void checkClipboard();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void checkClipboard();
      } else {
        // Ignore a read that started before the app lost focus.
        clipboardCheckSeq.current += 1;
      }
    });
    return () => {
      subscription.remove();
      clipboardCheckSeq.current += 1;
    };
  }, [checkClipboard]);

  useEffect(() => {
    if (
      !snapshot.paired ||
      snapshot.revoked ||
      snapshot.phase === 'paused'
    ) {
      setClipboardCandidate(null);
      setClipboardError(null);
    }
  }, [snapshot.paired, snapshot.revoked, snapshot.phase]);

  useEffect(() => {
    if (!clipboardCandidate) return;
    // Another path may sync this content while the dialog is open (for
    // example a pending quick-tile share). Close the offer once it appears
    // in history instead of presenting a duplicate.
    if (clipboardSyncCandidate(clipboardCandidate.clip, snapshot.history)) {
      return;
    }
    setClipboardCandidate(null);
    setClipboardError(null);
  }, [clipboardCandidate, snapshot.history]);

  useEffect(() => {
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === seenOutcome.current) return;
    seenOutcome.current = outcome.id;
    setToast(outcome);
  }, [snapshot.pairingOutcome]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  const navigate = (next: ConnectedTab, section?: HistorySection) => {
    if (next === 'history' && section) setHistorySection(section);
    if (next === tab) return;
    Keyboard.dismiss();
    setTab(next);
  };

  const syncClipboard = async () => {
    const candidate = clipboardCandidate;
    if (!candidate || clipboardSyncingRef.current) return;
    clipboardSyncingRef.current = true;
    setClipboardSyncing(true);
    setClipboardError(null);
    try {
      await runtime.sendClipboardSnapshot(candidate.clip);
      setClipboardCandidate(null);
      setToast({
        id: Date.now(),
        tone: 'success',
        message: '已同步当前剪贴板内容。',
      });
    } catch (caught) {
      setClipboardError(errorText(caught));
    } finally {
      clipboardSyncingRef.current = false;
      setClipboardSyncing(false);
    }
  };

  const dismissClipboard = () => {
    if (clipboardSyncingRef.current) return;
    if (clipboardCandidate) {
      const dismissed = dismissedClipboardRef.current ?? new Set<string>();
      dismissed.add(clipboardCandidate.signature);
      dismissedClipboardRef.current = dismissed;
      void rememberDismissedClipboard(clipboardCandidate.signature).catch(
        () => undefined,
      );
    }
    setClipboardCandidate(null);
    setClipboardError(null);
  };

  return (
    <View style={styles.root}>
      <View style={styles.topbar}>
        <View style={styles.wordmark}>
          <Text style={styles.brand} numberOfLines={1}>
            Necto
          </Text>
          <Text style={styles.slash}>/</Text>
          <Text style={styles.crumb} numberOfLines={1}>
            {current.label}
          </Text>
        </View>
        <StatusBadge snapshot={snapshot} />
      </View>

      {shareTransfer ? (
        <View
          style={styles.shareProgress}
          accessibilityRole="progressbar"
          accessibilityLabel={
            awaitingConfirmation
              ? `已发送 ${shareTransfer.name}，等待对方确认`
              : `正在发送 ${shareTransfer.name}`
          }
          accessibilityValue={{min: 0, max: 100, now: sharePercent}}>
          <View style={styles.shareProgressHead}>
            <View style={styles.shareProgressCopy}>
              <Text style={styles.shareProgressEyebrow}>
                {awaitingConfirmation
                  ? 'SHARING · 等待对方确认'
                  : 'SHARING · 分享发送中'}
              </Text>
              <Text style={styles.shareProgressName} numberOfLines={1}>
                {shareTransfer.name}
              </Text>
            </View>
            <Text style={styles.shareProgressPercent}>
              {shareTransfer.transferredBytes > 0
                ? `${sharePercent}%`
                : '准备中'}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                shareTransfer.cancelling ? '正在取消分享' : '取消分享'
              }
              accessibilityState={{disabled: Boolean(shareTransfer.cancelling)}}
              disabled={Boolean(shareTransfer.cancelling)}
              hitSlop={8}
              onPress={() => runtime.cancelShareTransfer()}
              style={[
                styles.shareCancel,
                shareTransfer.cancelling && styles.shareCancelDisabled,
              ]}>
              <Text style={styles.shareCancelText}>
                {shareTransfer.cancelling ? '正在取消…' : '取消'}
              </Text>
            </Pressable>
          </View>
          <View style={styles.shareProgressTrack}>
            <View
              style={[
                styles.shareProgressFill,
                {width: `${Math.max(2, sharePercent)}%`},
              ]}
            />
          </View>
          <Text style={styles.shareProgressMeta}>
            {awaitingConfirmation
              ? '文件已上传，正在等待对方确认接收…'
              : shareTransfer.transferredBytes > 0
              ? `${formatBytes(shareTransfer.transferredBytes)} / ${formatBytes(
                  shareTransfer.size,
                )} · 发送时可继续使用其他页面`
              : `${formatBytes(
                  shareTransfer.size,
                )} · 正在准备文件，发送时可继续使用其他页面`}
          </Text>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={styles.scrollView}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}>
        {tab === 'overview' ? (
          <OverviewTab
            snapshot={snapshot}
            onNavigate={navigate}
          />
        ) : tab === 'send' ? (
          <SendTab
            snapshot={snapshot}
            draft={sendDraft}
            onDraftChange={setSendDraft}
          />
        ) : tab === 'history' ? (
          <HistoryHubTab
            snapshot={snapshot}
            section={historySection}
            onSectionChange={setHistorySection}
          />
        ) : tab === 'devices' ? (
          <DevicesTab snapshot={snapshot} />
        ) : (
          <SettingsTab snapshot={snapshot} />
        )}
      </ScrollView>

      <View
        style={styles.tabBar}
        accessibilityRole="tablist"
        accessibilityLabel="主导航">
        {CONNECTED_TABS.map(item => {
          const active = item.key === tab;
          return (
            <Pressable
              key={item.key}
              testID={`tab-${item.key}`}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{selected: active}}
              onPress={() => navigate(item.key)}
              style={({pressed}) => [styles.tab, pressed && styles.tabPressed]}>
              <View
                testID={`tab-icon-surface-${item.key}`}
                style={styles.tabGlyphWrap}>
                <TabIcon
                  name={item.key}
                  active={active}
                  color={active ? C.accent : C.muted}
                />
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {toast ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[
            styles.toast,
            toast.tone === 'success' ? styles.toastSuccess : styles.toastDanger,
          ]}>
          <Text
            style={[
              styles.toastMark,
              toast.tone === 'success'
                ? styles.toastMarkSuccess
                : styles.toastMarkDanger,
            ]}>
            {toast.tone === 'success' ? '✓' : '!'}
          </Text>
          <Text
            style={[
              styles.toastMessage,
              toast.tone === 'success'
                ? styles.toastMessageSuccess
                : styles.toastMessageDanger,
            ]}>
            {toast.message}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭提示"
            onPress={() => setToast(null)}
            hitSlop={8}
            style={styles.toastClose}>
            <Text
              style={[
                styles.toastCloseText,
                toast.tone === 'success'
                  ? styles.toastCloseTextSuccess
                  : styles.toastCloseTextDanger,
              ]}>
              ×
            </Text>
          </Pressable>
        </View>
      ) : null}

      <ClipboardSyncDialog
        candidate={clipboardCandidate}
        syncing={clipboardSyncing}
        error={clipboardError}
        onSync={() => void syncClipboard()}
        onDismiss={dismissClipboard}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: C.bg,
  },
  wordmark: {flex: 1, flexDirection: 'row', alignItems: 'baseline'},
  brand: {fontSize: 18, fontWeight: '800', letterSpacing: 1.8, color: C.ink},
  slash: {fontSize: 15, color: C.faint, marginHorizontal: 7},
  crumb: {flexShrink: 1, fontSize: 12, fontWeight: '600', color: C.muted},
  shareProgress: {
    marginHorizontal: 14,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    elevation: 2,
    shadowColor: C.ink,
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
  },
  shareProgressHead: {flexDirection: 'row', alignItems: 'center', gap: 10},
  shareProgressCopy: {flex: 1},
  shareProgressEyebrow: {
    fontSize: 9,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.accent,
  },
  shareProgressName: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '700',
    color: C.ink,
    marginTop: 2,
  },
  shareProgressPercent: {
    fontSize: 12,
    fontWeight: '800',
    color: C.accent,
    fontVariant: ['tabular-nums'],
  },
  shareCancel: {
    marginLeft: 2,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  shareCancelDisabled: {opacity: 0.55},
  shareCancelText: {fontSize: 10.5, fontWeight: '700', color: C.muted},
  shareProgressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: C.divider,
    marginTop: 9,
  },
  shareProgressFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: C.accent,
  },
  shareProgressMeta: {
    fontSize: 10,
    lineHeight: 14,
    color: C.faint,
    marginTop: 6,
  },
  scrollView: {flex: 1},
  content: {paddingHorizontal: 18, paddingTop: 15, paddingBottom: 28},
  tabBar: {
    flexDirection: 'row',
    backgroundColor: C.card,
    borderTopWidth: 1,
    borderTopColor: C.line,
    paddingHorizontal: 7,
    paddingTop: 7,
    paddingBottom: 7,
    elevation: 12,
    shadowColor: C.ink,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: -3},
  },
  tab: {flex: 1, alignItems: 'center', paddingVertical: 2},
  tabPressed: {opacity: 0.65},
  tabGlyphWrap: {
    width: 32,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 10,
    lineHeight: 15,
    fontWeight: '600',
    color: C.muted,
    marginTop: 1,
  },
  tabLabelActive: {color: C.accent, fontWeight: '800'},
  toast: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 80,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    elevation: 14,
    shadowColor: C.ink,
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 4},
  },
  toastSuccess: {backgroundColor: C.ink, borderColor: C.ink},
  toastDanger: {backgroundColor: C.dangerSoft, borderColor: C.danger},
  toastMark: {fontSize: 15, lineHeight: 19, fontWeight: '800'},
  toastMarkSuccess: {color: '#a8d5b9'},
  toastMarkDanger: {color: C.danger},
  toastMessage: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  toastMessageSuccess: {color: C.card},
  toastMessageDanger: {color: C.danger},
  toastClose: {paddingHorizontal: 4, paddingVertical: 1},
  toastCloseText: {fontSize: 18, lineHeight: 18, fontWeight: '600'},
  toastCloseTextSuccess: {color: C.card},
  toastCloseTextDanger: {color: C.danger},
});
