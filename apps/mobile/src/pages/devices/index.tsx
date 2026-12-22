import React, {useEffect, useRef, useState} from 'react';
import {Image, Pressable, Text, View} from 'react-native';
import type {DevicePeerRecord} from '@necto/core-ts';
import type {LanDeviceInfo, RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative} from '@/services/native';
import {
  SasDialog,
  Button,
  ErrorBanner,
  Panel,
  PageHeading,
  StatusBadge,
} from '@/components';
import {C} from '@/constants/theme';
import {errorText, hexOf, platformLabel, shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';

function platformGlyph(platform: number): string {
  if (platform === 3) return '▯';
  if (platform === 4) return '▤';
  if (platform === 5) return '◎';
  return '▣';
}

function PeerRow({
  device,
  last,
  lanLine,
  lanFound = false,
}: {
  device: DevicePeerRecord;
  last: boolean;
  lanLine?: string;
  lanFound?: boolean;
}) {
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
        {lanLine ? (
          <Text style={[styles.peerLan, lanFound && styles.peerLanFound]}>
            {lanLine}
          </Text>
        ) : null}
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

export function DevicesPage({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lanDevices, setLanDevices] = useState<LanDeviceInfo[] | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const [lanScannedAt, setLanScannedAt] = useState<number | null>(null);
  const lanScanningRef = useRef(false);
  const lanScanRun = useRef(0);
  const lanMounted = useRef(true);
  const lanSupported = typeof nectoNative?.discoverLanDevices === 'function';
  const onlinePeers = snapshot.devices.filter(device => device.online).length;

  useEffect(() => {
    lanMounted.current = true;
    if (lanSupported) void scanLan();
    return () => {
      lanMounted.current = false;
    };
    // The supported native module does not change while the app is running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanSupported]);

  async function scanLan() {
    if (!lanSupported || lanScanningRef.current) return;
    const run = ++lanScanRun.current;
    lanScanningRef.current = true;
    setLanScanning(true);
    setLanError(null);
    try {
      const found = await runtime.scanLanDevices(1800);
      if (!lanMounted.current || run !== lanScanRun.current) return;
      setLanDevices(found);
      setLanScannedAt(Date.now());
    } catch (caught) {
      if (!lanMounted.current || run !== lanScanRun.current) return;
      setLanError(errorText(caught));
      setLanDevices(current => current ?? []);
    } finally {
      if (run === lanScanRun.current) {
        lanScanningRef.current = false;
        if (lanMounted.current) setLanScanning(false);
      }
    }
  }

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

  const lanById = new Map((lanDevices ?? []).map(device => [device.deviceId, device]));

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
                : snapshot.phase === 'connecting' ||
                  snapshot.phase === 'loading'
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

      {lanSupported ? (
        <Panel>
          <View style={styles.lanHead}>
            <View style={styles.flex}>
              <Text style={ui.eyebrow}>LAN · 本地网络</Text>
              <Text style={ui.sectionTitle}>当前 Wi-Fi 的 Necto 设备</Text>
            </View>
            <Button
              label={lanScanning ? '扫描中…' : '重新扫描'}
              variant="secondary"
              compact
              disabled={lanScanning}
              onPress={() => void scanLan()}
            />
          </View>
          <Text style={ui.body}>
            这里只列出当前 Wi-Fi 内能通过 mDNS 发现的 Necto 设备，与服务器在线状态无关。未配对设备仅显示设备 ID 和地址。
          </Text>
          {lanError ? <ErrorBanner message={lanError} /> : null}
          {lanDevices === null ? (
            <View style={styles.lanEmpty}>
              <Text style={styles.lanEmptyTitle}>
                {lanScanning ? '正在扫描当前 Wi-Fi…' : '等待扫描局域网。'}
              </Text>
              <Text style={styles.lanEmptyText}>
                如果另一台设备也打开了 Necto，它应该会出现在这里。
              </Text>
            </View>
          ) : lanDevices.length === 0 ? (
            <View style={styles.lanEmpty}>
              <Text style={styles.lanEmptyTitle}>没有发现局域网设备</Text>
              <Text style={styles.lanEmptyText}>
                请确认另一台设备已打开 Necto，并与手机连接到同一个 Wi-Fi（路由器未开启 AP 隔离）。
              </Text>
            </View>
          ) : (
            lanDevices.map((lan, index) => {
              const paired = snapshot.devices.find(
                device => hexOf(device.deviceId) === lan.deviceId,
              );
              return (
                <View
                  key={lan.deviceId}
                  style={[
                    styles.lanRow,
                    index < lanDevices.length - 1 && styles.lanRowBorder,
                  ]}>
                  <View style={styles.lanGlyph}>
                    <Text style={styles.lanGlyphText}>
                      {paired ? platformGlyph(paired.platform) : '?'}
                    </Text>
                  </View>
                  <View style={styles.peerBody}>
                    <Text style={styles.peerName} numberOfLines={1}>
                      {paired?.name || '未配对设备'}
                    </Text>
                    <Text style={styles.peerMeta}>
                      {paired
                        ? `${platformLabel(paired.platform)} · 已配对`
                        : '未加入当前设备组'}
                    </Text>
                    <Text style={styles.lanAddress}>{lan.address}</Text>
                  </View>
                  <View
                    style={[
                      styles.lanBadge,
                      paired ? styles.lanBadgePaired : null,
                    ]}>
                    <Text
                      style={[
                        styles.lanBadgeText,
                        paired ? styles.lanBadgeTextPaired : null,
                      ]}>
                      {paired ? '已配对' : '未配对'}
                    </Text>
                  </View>
                </View>
              );
            })
          )}
          {lanScannedAt ? (
            <Text style={ui.footnote}>
              最近扫描：{new Date(lanScannedAt).toLocaleTimeString()} · 当前发现{' '}
              {lanDevices?.length ?? 0} 台
            </Text>
          ) : null}
        </Panel>
      ) : null}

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
              连接服务器后，这里会显示同一设备组的其他设备。
            </Text>
          </View>
        ) : (
          snapshot.devices.map((device, index) => {
            const id = hexOf(device.deviceId);
            const lan = lanById.get(id);
            const lanLine = lanSupported
              ? lan
                ? `局域网 · ${lan.address}`
                : lanScanning
                ? '正在查找局域网…'
                : lanError
                ? '局域网扫描失败'
                : lanScannedAt
                ? '未在局域网发现'
                : '等待扫描局域网'
              : undefined;
            return (
              <PeerRow
                key={id}
                device={device}
                last={index === snapshot.devices.length - 1}
                lanLine={lanLine}
                lanFound={Boolean(lan)}
              />
            );
          })
        )}
      </Panel>

      <AddDevicePanel snapshot={snapshot} />
    </>
  );
}

/**
 * Phone-side inviter. The one-time code is short-lived and only kept in
 * memory; a new computer on the same Wi-Fi can pair without the server.
 */
function AddDevicePanel({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [invite, setInvite] = useState<{
    uri: string;
    expiresAtMs: number;
    png: string | null;
  } | null>(null);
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
    // desktop does; the outcome itself is toasted by Layout.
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
        try {
          png = await nectoNative.encodeQr(created.uri, 640);
        } catch {
          png = null;
        }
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
        新电脑与这台手机连接同一个 Wi-Fi 时，即使连不上服务器也能完成配对。
        让新电脑打开 Necto 的“加入设备组”，粘贴下方配对码，再核对 6 位验证码。
      </Text>
      {snapshot.phase === 'paused' ? (
        <Text style={ui.footnote}>
          同步已暂停。请先在“总览”或“设置”恢复同步。
        </Text>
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
              {expired
                ? '已过期，请重新生成'
                : `${minutes}:${seconds.toString().padStart(2, '0')} 后失效`}
            </Text>
            <Button
              label={copied ? '已复制' : '复制配对码'}
              onPress={() => void copy()}
              variant="ghost"
              compact
              disabled={expired}
            />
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
            <Text style={[styles.inviteHint, expired && {color: C.danger}]}>
              {expired
                ? '配对码已失效。请点“重新生成配对码”。'
                : '等待新设备使用配对码连接…'}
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
        配对码只在本机保留 5
        分钟、只能使用一次。配对成功后，新电脑会出现在已配对设备列表里，服务器恢复后会自动登记。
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

export default DevicesPage;
