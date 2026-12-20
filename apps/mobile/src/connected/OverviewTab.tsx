import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import type {HistoryEntry} from '../serialization';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {nectoNative} from '../native';
import {C} from '../theme';
import {
  Button,
  DirectionTag,
  EmptyState,
  ErrorBanner,
  Panel,
  PageHeading,
  errorText,
  formatBytes,
  formatWhen,
  statusColor,
  ui,
} from '../ui';
import type {ConnectedTab, HistorySection} from './tabs';

function heroCopy(
  snapshot: RuntimeSnapshot,
  onlinePeers: number,
): {title: string; note: string; pill: string} {
  switch (snapshot.phase) {
    case 'online':
      return {
        title:
          snapshot.transport === 'quic'
            ? '线已经接上了。'
            : '回退线路也接上了。',
        note: `手机正通过 ${(
          snapshot.transport ?? 'wss'
        ).toUpperCase()} 加密同步，另有 ${onlinePeers} 台设备在线。`,
        pill: `同步在线 · ${(snapshot.transport ?? 'wss').toUpperCase()}`,
      };
    case 'paused':
      return {
        title: '先歇一会儿。',
        note: '同步已经暂停，已经保存的历史不受影响。需要时在这里恢复。',
        pill: '已暂停同步',
      };
    case 'connecting':
      return {
        title: '正在把线接上。',
        note: '先尝试 QUIC 直连，必要时会回退到 WSS；不用手动操作。',
        pill: '正在连接',
      };
    case 'error':
      return {
        title: '这次没能接上。',
        note: 'Necto 会继续重试，也可以手动立即重连。已保存的历史仍然在本机。',
        pill: '连接遇到问题',
      };
    default:
      return {
        title: '暂时没有回声。',
        note: 'NAS 现在联系不上，Necto 会自动重试；恢复连接后会补收离线期间的内容。',
        pill: '离线 · 自动重试',
      };
  }
}

function todayStartMs(): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint: string;
}) {
  return (
    <View style={styles.statTile}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statHint}>{hint}</Text>
    </View>
  );
}

function RecentRow({
  entry,
  last,
  onPress,
}: {
  entry: HistoryEntry;
  last: boolean;
  onPress: () => void;
}) {
  const outgoing = entry.direction === 'out';
  const secondary = [
    formatWhen(entry.atMs),
    entry.kind === 'file' && entry.size ? formatBytes(entry.size) : null,
    entry.from ? `来自 ${entry.from}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({pressed}) => [
        styles.recentRow,
        !last && styles.recentRowBorder,
        pressed && styles.pressed,
      ]}>
      <DirectionTag outgoing={outgoing} />
      <View style={styles.recentBody}>
        <Text
          style={styles.recentText}
          numberOfLines={entry.kind === 'file' ? 1 : 2}>
          {entry.kind === 'file'
            ? `📎 ${entry.name || '未命名文件'}`
            : entry.text || '（空）'}
        </Text>
        <Text style={styles.recentMeta} numberOfLines={1}>
          {secondary}
        </Text>
      </View>
      <Text style={styles.recentArrow}>›</Text>
    </Pressable>
  );
}

export function OverviewTab({
  snapshot,
  onNavigate,
  draft,
  onDraftChange,
}: {
  snapshot: RuntimeSnapshot;
  onNavigate: (tab: ConnectedTab, historySection?: HistorySection) => void;
  draft: string;
  onDraftChange: (text: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [sendingClipboard, setSendingClipboard] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<'pause' | 'reconnect' | null>(
    null,
  );
  const online = snapshot.phase === 'online';
  const onlinePeers = snapshot.devices.filter(device => device.online).length;
  const textCount = snapshot.history.filter(
    entry => entry.kind === 'text',
  ).length;
  const fileCount = snapshot.history.length - textCount;
  const todayCount = snapshot.history.filter(
    entry => entry.atMs >= todayStartMs(),
  ).length;
  const copy = heroCopy(snapshot, onlinePeers);

  const send = async () => {
    if (!draft.trim() || sending || !online) return;
    setSending(true);
    setComposerError(null);
    setComposerNotice(null);
    try {
      await runtime.sendText(draft);
      onDraftChange('');
      setComposerNotice('已发送到同一 knot 的其他设备。');
    } catch (caught) {
      setComposerError(errorText(caught));
    } finally {
      setSending(false);
    }
  };

  const sendClipboardRich = async () => {
    if (!online || sendingClipboard) return;
    setSendingClipboard(true);
    setComposerError(null);
    setComposerNotice(null);
    try {
      await runtime.sendClipboardRich();
      setComposerNotice('已按剪贴板原格式发送。');
    } catch (caught) {
      setComposerError(errorText(caught));
    } finally {
      setSendingClipboard(false);
    }
  };

  const fillFromClipboard = async () => {
    if (!online) return;
    setComposerError(null);
    setComposerNotice(null);
    try {
      const clip = await nectoNative?.readClipboard();
      if (!clip || !clip.hasText || !clip.text) {
        setComposerError('剪贴板里没有文本。');
        return;
      }
      if (clip.sensitive) {
        setComposerError('系统把这个剪贴板条目标记为敏感，已跳过。');
        return;
      }
      onDraftChange(clip.text);
      setComposerNotice('已填入当前剪贴板内容，可以继续编辑。');
    } catch (caught) {
      setComposerError(errorText(caught));
    }
  };

  const togglePause = async () => {
    if (actionBusy) return;
    setActionBusy('pause');
    setActionError(null);
    try {
      if (snapshot.phase === 'paused') await runtime.resume();
      else await runtime.pause();
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setActionBusy(null);
    }
  };

  const reconnect = async () => {
    if (actionBusy || snapshot.phase === 'paused') return;
    setActionBusy('reconnect');
    setActionError(null);
    try {
      await runtime.reconnectNow();
    } catch (caught) {
      setActionError(errorText(caught));
    } finally {
      setActionBusy(null);
    }
  };

  const recent = snapshot.history.slice(0, 4);

  return (
    <>
      <PageHeading
        eyebrow="OVERVIEW · 今天"
        title="把今天，系在一起。"
        description="手机在后台收发文字和文件；这里可以一眼看到连接、最近往来和发送入口。"
      />

      <View style={styles.hero}>
        <View style={styles.heroPill}>
          <View
            style={[
              styles.heroDot,
              {backgroundColor: statusColor(snapshot.phase)},
            ]}
          />
          <Text style={styles.heroPillText}>{copy.pill}</Text>
        </View>
        <Text style={styles.heroTitle}>{copy.title}</Text>
        <Text style={styles.heroNote}>{copy.note}</Text>
        <Text style={styles.heroDevice}>
          本机 {snapshot.deviceName} · 设备 ID{' '}
          {(snapshot.deviceId || '—').slice(0, 8)}…
        </Text>
        <View style={styles.heroActions}>
          <Button
            label={snapshot.phase === 'paused' ? '恢复同步' : '暂停同步'}
            variant="secondary"
            disabled={actionBusy !== null}
            onPress={() => void togglePause()}
            style={styles.heroButton}
          />
          <Button
            label="立即重连"
            variant="secondary"
            disabled={snapshot.phase === 'paused' || actionBusy !== null}
            onPress={() => void reconnect()}
            style={styles.heroButton}
          />
        </View>
      </View>

      {snapshot.error ? (
        <ErrorBanner message={snapshot.error} style={styles.errorBeforeStats} />
      ) : null}
      {actionError ? (
        <ErrorBanner message={actionError} style={styles.errorBeforeStats} />
      ) : null}

      <View style={styles.statsRow}>
        <StatTile
          label="本机记录"
          value={snapshot.history.length}
          hint="文字与文件"
        />
        <StatTile
          label="今日收发"
          value={todayCount}
          hint={`文字 ${textCount} · 文件 ${fileCount}`}
        />
        <StatTile label="在线设备" value={onlinePeers} hint="同一 knot" />
      </View>

      <Panel>
        <Text style={ui.eyebrow}>SEND · 发一段文字</Text>
        <Text style={ui.sectionTitle}>说给另一台设备听。</Text>
        <TextInput
          style={[ui.input, styles.composer]}
          value={draft}
          onChangeText={value => {
            onDraftChange(value);
            setComposerNotice(null);
          }}
          placeholder={
            online ? '输入要同步到其他设备的文字…' : '离线，恢复连接后可以发送'
          }
          placeholderTextColor={C.faint}
          multiline
          textAlignVertical="top"
          editable={online}
        />
        {composerError ? <ErrorBanner message={composerError} /> : null}
        {composerNotice ? (
          <Text style={styles.successText}>{composerNotice}</Text>
        ) : null}
        <View style={styles.composerActions}>
          <Button
            label="读剪贴板"
            variant="secondary"
            disabled={!online || sending}
            onPress={() => void fillFromClipboard()}
            style={styles.flexButton}
          />
          <Button
            label={sending ? '发送中…' : online ? '发送' : '离线，暂不能发送'}
            variant="primary"
            disabled={!online || !draft.trim() || sending}
            onPress={() => void send()}
            style={styles.flexButton}
          />
        </View>
        <Button
          label={sendingClipboard ? '发送剪贴板中…' : '发送剪贴板原文'}
          variant="ghost"
          disabled={!online || sending || sendingClipboard}
          onPress={() => void sendClipboardRich()}
          style={styles.flexButton}
        />
        <Text style={ui.footnote}>
          也可以从任意应用的分享菜单选择
          Necto；图片与文件会走加密文件投递，不会进入文字历史。
        </Text>
      </Panel>

      <Panel style={styles.recentPanel}>
        <View style={styles.recentHead}>
          <View style={styles.recentHeadCopy}>
            <Text style={ui.eyebrow}>RECENT · 最近</Text>
            <Text style={ui.sectionTitle}>刚刚的往来</Text>
          </View>
          <Button
            label="全部历史 ›"
            variant="ghost"
            compact
            onPress={() => onNavigate('history', 'clipboard')}
          />
        </View>
        {recent.length === 0 ? (
          <EmptyState
            glyph="○"
            title="还没有往来。"
            description="发一段文字，或从其他设备发来内容，这里就会留下记录。"
          />
        ) : (
          recent.map((entry, index) => (
            <RecentRow
              key={`${entry.id}-${entry.atMs}`}
              entry={entry}
              last={index === recent.length - 1}
              onPress={() =>
                onNavigate(
                  'history',
                  entry.kind === 'file' ? 'files' : 'clipboard',
                )
              }
            />
          ))
        )}
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flexButton: {flex: 1},
  hero: {
    backgroundColor: C.ink,
    borderRadius: 24,
    padding: 22,
    marginBottom: 14,
    overflow: 'hidden',
  },
  heroPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  heroDot: {width: 7, height: 7, borderRadius: 4, marginRight: 6},
  heroPillText: {
    fontSize: 10,
    fontWeight: '600',
    color: 'rgba(255,253,246,0.82)',
  },
  heroTitle: {
    fontSize: 30,
    lineHeight: 37,
    fontWeight: '800',
    color: C.card,
    letterSpacing: -0.6,
    marginTop: 18,
  },
  heroNote: {
    fontSize: 12,
    lineHeight: 19,
    color: 'rgba(255,253,246,0.58)',
    marginTop: 8,
  },
  heroDevice: {
    fontSize: 10,
    lineHeight: 15,
    color: 'rgba(255,253,246,0.38)',
    marginTop: 9,
  },
  heroActions: {flexDirection: 'row', gap: 10, marginTop: 18},
  heroButton: {flex: 1},
  errorBeforeStats: {marginBottom: 14},
  statsRow: {flexDirection: 'row', gap: 8, marginBottom: 14},
  statTile: {
    flex: 1,
    minHeight: 92,
    backgroundColor: C.card,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: C.line,
    paddingHorizontal: 11,
    paddingVertical: 11,
  },
  statLabel: {fontSize: 10, fontWeight: '600', color: C.muted},
  statValue: {
    fontSize: 27,
    lineHeight: 31,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
    marginTop: 5,
  },
  statHint: {fontSize: 8.5, lineHeight: 12, color: C.faint, marginTop: 4},
  composer: {minHeight: 88, textAlignVertical: 'top'},
  composerActions: {flexDirection: 'row', gap: 10, marginTop: 10},
  successText: {fontSize: 11, lineHeight: 16, color: C.accent, marginTop: 8},
  recentPanel: {padding: 0, overflow: 'hidden'},
  recentHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },
  recentHeadCopy: {flex: 1},
  recentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  recentRowBorder: {borderBottomWidth: 1, borderBottomColor: C.divider},
  pressed: {backgroundColor: C.paperQuiet},
  recentBody: {flex: 1},
  recentText: {fontSize: 12, lineHeight: 17, color: C.ink},
  recentMeta: {fontSize: 9.5, lineHeight: 14, color: C.faint, marginTop: 3},
  recentArrow: {fontSize: 22, lineHeight: 23, color: C.faint},
});
