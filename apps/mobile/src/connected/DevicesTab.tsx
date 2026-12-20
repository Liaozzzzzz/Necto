import React, {useEffect, useRef, useState} from 'react';
import {Image, Pressable, StyleSheet, Text, View} from 'react-native';
import type {DevicePeerRecord} from '@necto/core-ts';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {nectoNative} from '../native';
import {SasDialog} from '../SasDialog';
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

      <AddDevicePanel snapshot={snapshot} />
    </>
  );
}

/**
 * Phone-side inviter. The one-time code is short-lived and only kept in
 * memory; a new computer on the same Wi-Fi can pair without the NAS.
 */
function AddDevicePanel({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [invite, setInvite] = useState<{uri: string; expiresAtMs: number; png: string | null} | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
  const handledOutcome = useRef<number | null>(null);

  useEffect(() => {
    if (!invite) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [invite]);

  const remaining = invite ? Math.max(0, invite.expiresAtMs - nowMs) : 0;
  const expired = invite !== null && remaining <= 0;
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  const sas = invite ? snapshot.pairingSas : null;
  const sasAcknowledged = sas !== null && acknowledgedSas === sas;

  useEffect(() => {
    // A confirmed or abandoned invitation closes its code card, just like the
    // desktop does; the outcome itself is toasted by ConnectedShell.
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === handledOutcome.current) return;
    handledOutcome.current = outcome.id;
    setInvite(null);
    setAcknowledgedSas(null);
    setError(null);
    setCopied(false);
  }, [snapshot.pairingOutcome]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const created = await runtime.createPairingInvitation();
      let png: string | null = null;
      if (nectoNative?.encodeQr) {
        try { png = await nectoNative.encodeQr(created.uri, 640); } catch { png = null; }
      }
      setInvite({...created, png});
      setAcknowledgedSas(null);
      setNowMs(Date.now());
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    runtime.cancelPairingInvitation();
    setInvite(null);
    setAcknowledgedSas(null);
    setError(null);
  };

  const copy = async () => {
    if (!invite || !nectoNative) return;
    try {
      await nectoNative.writeClipboard(invite.uri);
      setCopied(true);
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <Panel>
      <Text style={ui.eyebrow}>ADD DEVICE · 添加设备</Text>
      <Text style={ui.sectionTitle}>让新电脑加入设备组</Text>
      <Text style={ui.body}>
        新电脑与这台手机连接同一个 Wi-Fi 时，即使连不上 NAS 也能完成配对。
        让新电脑打开 Necto 的“加入设备组”，粘贴下方配对码，再核对 6 位验证码。
      </Text>
      {snapshot.phase === 'paused' ? (
        <Text style={ui.footnote}>同步已暂停。请先在“总览”或“设置”恢复同步。</Text>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      <Button
        label={invite ? '重新生成配对码' : busy ? '正在生成…' : '生成配对码'}
        onPress={() => void create()}
        variant="primary"
        disabled={busy || snapshot.phase === 'paused'}
        style={styles.fullButton}
      />
      {invite ? (
        <View style={styles.inviteBox}>
          {invite.png ? (
            <Image
              accessibilityLabel="配对二维码"
              source={{uri: `data:image/png;base64,${invite.png}`}}
              style={styles.inviteQr}
            />
          ) : null}
          <Text style={styles.inviteLabel}>配对码</Text>
          <Text selectable style={styles.inviteUri} numberOfLines={6}>
            {invite.uri}
          </Text>
          <View style={styles.inviteMetaRow}>
            <Text style={[styles.inviteMeta, expired && {color: C.danger}]}>
              {expired ? '已过期，请重新生成' : `${minutes}:${seconds.toString().padStart(2, '0')} 后失效`}
            </Text>
            <Button label={copied ? '已复制' : '复制配对码'} onPress={() => void copy()} variant="ghost" compact disabled={expired} />
          </View>
          {sas ? (
            <View style={styles.pendingRow}>
              <Text style={styles.pendingText}>
                新设备 {shortId(snapshot.pairingCandidateId)} 正在配对，请核对 6
                位验证码。
              </Text>
              {sasAcknowledged ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="查看验证码"
                  onPress={() => setAcknowledgedSas(null)}
                  hitSlop={8}>
                  <Text style={styles.reviewLink}>查看验证码</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <Text
              style={[
                styles.inviteHint,
                expired && {color: C.danger},
              ]}>
              {expired ? '配对码已失效。请点“重新生成配对码”。' : '等待新设备使用配对码连接…'}
            </Text>
          )}
          <Button
            label="关闭配对码"
            onPress={close}
            variant="ghost"
            style={styles.fullButton}
          />
        </View>
      ) : null}
      <Text style={ui.footnote}>
        配对码只在本机保留 5 分钟、只能使用一次。配对成功后，新电脑会出现在已配对设备列表里，NAS 恢复后会自动登记。
      </Text>
      <SasDialog
        mode="invite"
        sas={sas && !sasAcknowledged ? sas : null}
        candidateId={snapshot.pairingCandidateId}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
    </Panel>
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
  inviteBox: {marginTop: 12, alignItems: 'center'},
  inviteQr: {width: 224, height: 224, borderRadius: 18, backgroundColor: '#fff', marginBottom: 12},
  inviteLabel: {alignSelf: 'flex-start', fontSize: 10.5, fontWeight: '700', color: C.muted},
  inviteUri: {
    alignSelf: 'stretch', marginTop: 4, padding: 10, borderRadius: 12, backgroundColor: C.paperInput,
    fontFamily: 'monospace', fontSize: 9.5, lineHeight: 14, color: C.ink,
  },
  inviteMetaRow: {alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6},
  inviteMeta: {fontSize: 11, fontWeight: '600', color: C.muted},
  inviteHint: {marginTop: 10, fontSize: 11, color: C.muted},
  pendingRow: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 10,
  },
  pendingText: {flex: 1, fontSize: 11, lineHeight: 16, color: C.muted},
  reviewLink: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '700',
    color: C.accent,
    textDecorationLine: 'underline',
  },
});
