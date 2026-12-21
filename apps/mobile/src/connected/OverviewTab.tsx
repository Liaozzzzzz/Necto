import React, {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {HistoryEntry} from '../serialization';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {historySourceText} from '../deviceNames';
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
        title: '已连接',
        note:
          onlinePeers > 0
            ? `手机正在通过加密连接同步，另有 ${onlinePeers} 台设备在线。`
            : '手机正在通过加密连接同步，目前没有其他设备在线。',
        pill: '已连接',
      };
    case 'paused':
      return {
        title: '同步已暂停',
        note: '同步已暂停，已保存的历史不受影响。需要时可在此恢复。',
        pill: '已暂停同步',
      };
    case 'connecting':
      return {
        title: '正在连接…',
        note: '正在连接服务器；同一局域网内的已配对设备仍可直连收发。',
        pill: '正在连接',
      };
    case 'error':
      return {
        title: '连接遇到问题',
        note: 'Necto 会继续重试，也可以手动立即重连；同一局域网内的已配对设备仍可直连收发。',
        pill: '连接异常',
      };
    default:
      return {
        title: '已离线',
        note: '当前无法连接服务器，Necto 会自动重试；同一局域网内的已配对设备无需服务器也可直接收发。',
        pill: '服务器离线 · 可局域网直连',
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
  source,
  last,
  onPress,
}: {
  entry: HistoryEntry;
  source: string;
  last: boolean;
  onPress: () => void;
}) {
  const outgoing = entry.direction === 'out';
  const secondary = [
    formatWhen(entry.atMs),
    entry.kind === 'file' && entry.size ? formatBytes(entry.size) : null,
    source,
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
}: {
  snapshot: RuntimeSnapshot;
  onNavigate: (
    tab: ConnectedTab,
    historySection?: HistorySection,
    entryId?: string,
  ) => void;
}) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<'pause' | 'reconnect' | null>(
    null,
  );
  const onlinePeers = snapshot.devices.filter(device => device.online).length;
  const todayEntries = snapshot.history.filter(
    entry => entry.atMs >= todayStartMs(),
  );
  const todayTextCount = todayEntries.filter(entry => entry.kind === 'text').length;
  const todayFileCount = todayEntries.length - todayTextCount;
  const copy = heroCopy(snapshot, onlinePeers);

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
        eyebrow="OVERVIEW · 总览"
        title="总览"
        description="查看连接状态、今日概况和最近记录。"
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
          value={todayEntries.length}
          hint={`文字 ${todayTextCount} · 文件 ${todayFileCount}`}
        />
        <StatTile label="在线设备" value={onlinePeers} hint="同一设备组" />
      </View>

      <Panel style={styles.recentPanel}>
        <View style={styles.recentHead}>
          <View style={styles.recentHeadCopy}>
            <Text style={ui.eyebrow}>RECENT · 最近</Text>
            <Text style={ui.sectionTitle}>最近记录</Text>
          </View>
          <Button
            label="查看剪贴板历史 ›"
            variant="ghost"
            compact
            onPress={() => onNavigate('history', 'clipboard')}
          />
        </View>
        {recent.length === 0 ? (
          <EmptyState
            glyph="○"
            title="还没有记录。"
            description="收到或发送内容后，这里会显示最近记录。"
          />
        ) : (
          recent.map((entry, index) => (
            <RecentRow
              key={`${entry.id}-${entry.atMs}`}
              entry={entry}
              source={historySourceText(snapshot, entry)}
              last={index === recent.length - 1}
              onPress={() =>
                entry.kind === 'file'
                  ? onNavigate('history', 'files')
                  : onNavigate('history', 'clipboard', entry.id)
              }
            />
          ))
        )}
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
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
