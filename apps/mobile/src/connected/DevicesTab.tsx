import React, {useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {DevicePeerRecord} from '@necto/core-ts';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {C} from '../theme';
import {
  Button,
  ErrorBanner,
  Panel,
  PageHeading,
  StatusBadge,
  errorText,
  hexOf,
  platformLabel,
  shortId,
  ui,
} from '../ui';

function platformGlyph(platform: number): string {
  if (platform === 3) return '▯';
  if (platform === 4) return '▤';
  if (platform === 5) return '◎';
  return '▣';
}

function PeerRow({device, last}: {device: DevicePeerRecord; last: boolean}) {
  const id = hexOf(device.deviceId);
  const name = device.name || shortId(id);
  return (
    <View style={[styles.peerRow, !last && styles.peerBorder]}>
      <View style={styles.peerGlyph}>
        <Text style={styles.peerGlyphText}>
          {platformGlyph(device.platform)}
        </Text>
      </View>
      <View style={styles.peerBody}>
        <Text style={styles.peerName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.peerMeta}>
          {platformLabel(device.platform)} · {shortId(id)}
        </Text>
      </View>
      <View
        style={[styles.peerState, !device.online && styles.peerStateOffline]}>
        <View
          style={[
            styles.peerDot,
            {backgroundColor: device.online ? C.accent : C.faint},
          ]}
        />
        <Text
          style={[
            styles.peerStateText,
            {color: device.online ? C.accent : C.muted},
          ]}>
          {device.online ? '在线' : '离线'}
        </Text>
      </View>
    </View>
  );
}

function Detail({label, value}: {label: string; value: string}) {
  return (
    <View style={styles.detailItem}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

export function DevicesTab({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onlinePeers = snapshot.devices.filter(device => device.online).length;

  const reconnect = async () => {
    if (reconnecting || snapshot.phase === 'paused') return;
    setReconnecting(true);
    setError(null);
    try {
      await runtime.reconnectNow();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <>
      <PageHeading
        eyebrow="DEVICES · 设备"
        title="设备"
        description="查看当前手机、同一设备组的其他设备及在线状态。"
      />

      <Panel>
        <View style={ui.rowBetween}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>THIS DEVICE · 当前设备</Text>
            <Text style={styles.deviceTitle}>{snapshot.deviceName}</Text>
          </View>
          <StatusBadge snapshot={snapshot} />
        </View>

        <View style={styles.identityBox}>
          <View style={styles.deviceGlyph}>
            <Text style={styles.deviceGlyphText}>{platformGlyph(3)}</Text>
          </View>
          <View style={styles.flex}>
            <Text style={styles.identityPlatform}>
              Android · {snapshot.model}
            </Text>
            <Text style={styles.identityId} selectable>
              设备 ID {snapshot.deviceId || '—'}
            </Text>
          </View>
        </View>

        <View style={styles.detailGrid}>
          <Detail label="配对状态" value="已配对" />
          <Detail
            label="在线设备"
            value={onlinePeers > 0 ? `${onlinePeers} 台` : '仅本机'}
          />
          <Detail
            label="连接方式"
            value={
              snapshot.transport === 'quic'
                ? '局域网直连'
                : snapshot.transport
                ? '备用线路'
                : '—'
            }
          />
          <Detail
            label="同步状态"
            value={
              snapshot.phase === 'online'
                ? '已连接'
                : snapshot.phase === 'paused'
                ? '已暂停'
                : snapshot.phase === 'connecting' || snapshot.phase === 'loading'
                ? '正在连接'
                : '已离线'
            }
          />
        </View>

        {snapshot.error ? <ErrorBanner message={snapshot.error} /> : null}
        {error ? <ErrorBanner message={error} /> : null}

        <Button
          label={reconnecting ? '正在重连…' : '立即重连'}
          variant="secondary"
          disabled={reconnecting || snapshot.phase === 'paused'}
          onPress={() => void reconnect()}
          style={styles.fullButton}
        />
        {snapshot.phase === 'paused' ? (
          <Text style={ui.footnote}>
            同步已暂停。请到“总览”或“设置”恢复同步。
          </Text>
        ) : null}
      </Panel>

      <Panel style={styles.peerPanel}>
        <View style={styles.peerHead}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>PEERS · 已配对设备</Text>
            <Text style={ui.sectionTitle}>同一设备组的其他设备</Text>
          </View>
          <Text style={styles.peerCount}>{snapshot.devices.length} 台</Text>
        </View>
        {snapshot.devices.length === 0 ? (
          <View style={styles.peerEmpty}>
            <Text style={styles.peerEmptyTitle}>还没有收到设备列表。</Text>
            <Text style={styles.peerEmptyText}>
              连接 NAS 后，这里会显示同一设备组的其他设备。
            </Text>
          </View>
        ) : (
          snapshot.devices.map((device, index) => (
            <PeerRow
              key={hexOf(device.deviceId)}
              device={device}
              last={index === snapshot.devices.length - 1}
            />
          ))
        )}
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>ADD DEVICE · 加入新设备</Text>
        <Text style={ui.sectionTitle}>让新设备加入设备组</Text>
        <Text style={ui.body}>
          在已配对的桌面设备上打开“设备”页生成配对码，再让新设备扫码并核对
          6 位验证码。手机不能生成配对码，只能加入已有的设备组。
        </Text>
        <Text style={ui.footnote}>
          新设备加入后，会自动出现在上面的已配对设备列表里。
        </Text>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flex: {flex: 1},
  deviceTitle: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.3,
  },
  identityBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: C.paperInput,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: C.divider,
    padding: 12,
    marginTop: 14,
  },
  deviceGlyph: {
    width: 44,
    height: 44,
    borderRadius: 13,
    backgroundColor: C.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceGlyphText: {fontSize: 23, color: C.card},
  identityPlatform: {fontSize: 12, fontWeight: '700', color: C.ink},
  identityId: {
    fontFamily: 'monospace',
    fontSize: 9.5,
    lineHeight: 15,
    color: C.faint,
    marginTop: 3,
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 14,
    rowGap: 12,
  },
  detailItem: {width: '50%'},
  detailLabel: {fontSize: 10, color: C.faint},
  detailValue: {fontSize: 12, fontWeight: '600', color: C.ink, marginTop: 2},
  fullButton: {marginTop: 14},
  peerPanel: {padding: 0, overflow: 'hidden'},
  peerHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 16,
    paddingBottom: 7,
  },
  peerCount: {fontSize: 11, color: C.faint},
  peerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  peerBorder: {borderBottomWidth: 1, borderBottomColor: C.divider},
  peerGlyph: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: C.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  peerGlyphText: {fontSize: 18, color: C.accent},
  peerBody: {flex: 1},
  peerName: {fontSize: 12.5, fontWeight: '700', color: C.ink},
  peerMeta: {fontSize: 9.5, lineHeight: 14, color: C.faint, marginTop: 2},
  peerState: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 20,
    backgroundColor: C.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  peerStateOffline: {backgroundColor: C.bg},
  peerStateText: {fontSize: 9.5, fontWeight: '700'},
  peerDot: {width: 6, height: 6, borderRadius: 3, marginRight: 4},
  peerEmpty: {paddingHorizontal: 16, paddingBottom: 18, paddingTop: 6},
  peerEmptyTitle: {fontSize: 13, fontWeight: '600', color: C.ink},
  peerEmptyText: {fontSize: 11, lineHeight: 17, color: C.muted, marginTop: 3},
});
