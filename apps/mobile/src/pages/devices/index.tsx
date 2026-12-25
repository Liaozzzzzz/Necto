import React, {useEffect, useRef, useState} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Image, Pressable, Text, View} from 'react-native';
import type {DevicePeerRecord, PairingPeerInfo} from '@necto/core-ts';
import type {LanDeviceInfo, RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {nectoNative} from '@/services/native';
import {
  SasDialog,
  Button,
  ConfirmDialog,
  ErrorBanner,
  Panel,
  PageHeading,
  StatusBadge,
  useAppToast,
} from '@/components';
import {C} from '@/constants/theme';
import {errorText, hexOf, platformLabel, shortId} from '@/utils';
import {ui} from '@/styles/common.styles';
import {PairingCard} from '@/pages/onboarding';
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
  connections,
  links,
  onOpen,
}: {
  device: DevicePeerRecord;
  last: boolean;
  connections?: {shared: boolean; local: boolean};
  links?: {server: boolean; local: boolean};
  onOpen?: (device: DevicePeerRecord) => void;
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
        {connections?.shared || connections?.local ? (
          <Text style={styles.peerMeta}>
            {`配对：${[
              connections.local ? '局域网' : null,
              connections.shared ? '服务器' : null,
            ].filter(Boolean).join(' · ')}`}
          </Text>
        ) : null}
        {device.online ? (
          <Text style={styles.peerMeta}>
            {`当前连接：${[
              links?.local ? '局域网' : null,
              links?.server ? '服务器' : null,
            ].filter(Boolean).join(' · ') || '已连接'}`}
          </Text>
        ) : (
          <Text style={styles.peerMeta}>当前未连接</Text>
        )}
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
      {onOpen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看设备详情 ${name}`}
          hitSlop={8}
          onPress={() => onOpen(device)}
          style={styles.manageButton}>
          <Text style={styles.manageButtonText}>详情</Text>
        </Pressable>
      ) : null}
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

export function DevicesPage({
  snapshot,
  onOpenDevice,
}: {
  snapshot: RuntimeSnapshot;
  onOpenDevice?: (deviceId: string, lanAddress?: string) => void;
}) {
  const {showToast} = useAppToast();
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lanDevices, setLanDevices] = useState<LanDeviceInfo[] | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [lanError, setLanError] = useState<string | null>(null);
  const [lanScannedAt, setLanScannedAt] = useState<number | null>(null);
  const [pairingLanId, setPairingLanId] = useState<string | null>(null);
  const [lanSasRequest, setLanSasRequest] = useState<{
    sas: string;
    inviterName?: string;
    inviterId?: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const [confirmLeaveShared, setConfirmLeaveShared] = useState(false);
  const [leaveSharedBusy, setLeaveSharedBusy] = useState(false);
  const [hideOffline, setHideOffline] = useState(false);
  const [loadedHideOffline, setLoadedHideOffline] = useState(false);
  const lanScanningRef = useRef(false);
  const lanScanRun = useRef(0);
  const lanMounted = useRef(true);
  const lanSupported = typeof nectoNative?.discoverLanDevices === 'function';

  useEffect(() => {
    lanMounted.current = true;
    if (lanSupported) void scanLan();
    return () => {
      lanMounted.current = false;
    };
    // The supported native module does not change while the app is running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanSupported]);

  useEffect(() => {
    void AsyncStorage.getItem('necto.hideOffline.mobile')
      .then(value => setHideOffline(value === '1'))
      .catch(() => undefined)
      .finally(() => setLoadedHideOffline(true));
  }, []);

  useEffect(() => {
    if (!loadedHideOffline) return;
    void AsyncStorage.setItem('necto.hideOffline.mobile', hideOffline ? '1' : '0').catch(() => undefined);
  }, [hideOffline, loadedHideOffline]);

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

  const leaveSharedGroup = async () => {
    if (leaveSharedBusy) return;
    setLeaveSharedBusy(true);
    try {
      await runtime.leaveSharedGroup();
      setConfirmLeaveShared(false);
      showToast('已退出服务器设备网络。局域网直连不受影响。', 'success');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setLeaveSharedBusy(false);
    }
  };

  const pairLan = async (deviceId: string) => {
    if (pairingLanId) return;
    setPairingLanId(deviceId);
    try {
      await runtime.pairLanDiscovered(deviceId, (sas, peer: PairingPeerInfo) =>
        new Promise<boolean>(resolve => {
          setLanSasRequest({
            sas,
            inviterName: peer?.name,
            inviterId: peer?.deviceId ? hexOf(peer.deviceId) : undefined,
            resolve,
          });
        }),
      );
      showToast('已通过局域网发起配对，请核对 6 位验证码。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setPairingLanId(null);
    }
  };

  const answerLanSas = (ok: boolean) => {
    const request = lanSasRequest;
    setLanSasRequest(null);
    request?.resolve(ok);
  };

  const lanById = new Map((lanDevices ?? []).map(device => [device.deviceId, device]));
  const devicesWithPresence = snapshot.devices;
  const onlinePeers = devicesWithPresence.filter(device => device.online).length;
  const visibleDevices = hideOffline
    ? devicesWithPresence.filter(device => device.online)
    : devicesWithPresence;

  return (
    <>
      <PageHeading
        eyebrow="DEVICES · 设备"
        title="设备"
        description="查看当前手机、已配对设备及其连接方式。"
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

        {!snapshot.localOnly ? (
          <Button
            label={reconnecting ? '正在重连…' : '立即重连'}
            variant="secondary"
            disabled={reconnecting || snapshot.phase === 'paused'}
            onPress={() => void reconnect()}
            style={styles.fullButton}
          />
        ) : null}
        {snapshot.paired && !snapshot.localOnly ? (
          <Button
            label="退出服务器设备网络"
            variant="secondary"
            disabled={leaveSharedBusy}
            onPress={() => setConfirmLeaveShared(true)}
            style={styles.fullButton}
          />
        ) : null}
        {snapshot.phase === 'paused' ? (
          <Text style={ui.footnote}>
            同步已暂停。请到“总览”或“设置”恢复同步。
          </Text>
        ) : null}
        {snapshot.paired && snapshot.localOnly ? <PairingCard embedded onPaired={() => undefined} /> : null}
      </Panel>

      <ConfirmDialog
        visible={confirmLeaveShared}
        title="退出服务器设备网络？"
        description="退出后本机不再同步当前服务器设备网络，已收到的历史仍保留在本机；局域网直连不受影响。之后可以加入另一个服务器设备网络。"
        confirmLabel="退出"
        busy={leaveSharedBusy}
        onConfirm={() => void leaveSharedGroup()}
        onCancel={() => {
          if (!leaveSharedBusy) setConfirmLeaveShared(false);
        }}
      />

      <Panel style={styles.peerPanel}>
        <View style={styles.peerHead}>
          <View style={styles.flex}>
            <Text style={ui.eyebrow}>PEERS · 设备列表</Text>
            <Text style={ui.sectionTitle}>设备列表</Text>
          </View>
          <Text style={styles.peerCount}>{visibleDevices.length} / {snapshot.devices.length} 台</Text>
        </View>
        <Text style={[ui.body, styles.peerIntro]}>
          设备行显示配对方式是局域网还是服务器，以及当前实际使用的连接方式。
        </Text>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{checked: hideOffline}}
          accessibilityLabel="隐藏离线设备"
          onPress={() => setHideOffline(current => !current)}
          style={styles.hideOfflineRow}>
          <View style={[styles.hideOfflineCheck, hideOffline && styles.hideOfflineCheckOn]}>
            <Text style={styles.hideOfflineCheckText}>{hideOffline ? '✓' : ''}</Text>
          </View>
          <Text style={styles.hideOfflineText}>隐藏离线设备</Text>
        </Pressable>
        {snapshot.devices.length === 0 ? (
          <View style={styles.peerEmpty}>
            <Text style={styles.peerEmptyTitle}>还没有收到设备列表。</Text>
            <Text style={styles.peerEmptyText}>
              连接服务器或与附近设备配对后，这里会显示其他设备及它的连接方式。
            </Text>
          </View>
        ) : visibleDevices.length === 0 ? (
          <View style={styles.peerEmpty}>
            <Text style={styles.peerEmptyTitle}>当前没有在线的其他设备。</Text>
            <Pressable onPress={() => setHideOffline(false)} hitSlop={8}>
              <Text style={styles.reviewLink}>显示离线设备</Text>
            </Pressable>
          </View>
        ) : (
          visibleDevices.map((device, index) => {
            const id = hexOf(device.deviceId);
            return (
              <PeerRow
                key={id}
                device={device}
                last={index === visibleDevices.length - 1}
                onOpen={onOpenDevice
                  ? target => {
                      const targetId = hexOf(target.deviceId);
                      onOpenDevice(targetId, lanById.get(targetId)?.address);
                    }
                  : undefined}
                connections={snapshot.deviceConnections?.[id]}
                links={snapshot.deviceLinks?.[id]}
              />
            );
          })
        )}
        {snapshot.paired && !snapshot.localOnly ? <AddDevicePanel snapshot={snapshot} embedded /> : null}
      </Panel>

      {lanSupported ? (
        <Panel>
          <View style={styles.lanHead}>
            <View style={styles.flex}>
              <Text style={ui.eyebrow}>NEARBY · 附近设备</Text>
              <Text style={ui.sectionTitle}>附近设备</Text>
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
            这里列出同一 Wi-Fi 内已打开 Necto 的附近设备。点击“配对”后，由对方允许并核对 6 位验证码，即可建立局域网配对并直接同步。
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
              const displayName =
                paired?.name || lan.name?.trim() || '未配对设备';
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
                      {displayName}
                    </Text>
                    <Text style={styles.peerMeta}>
                      {paired
                        ? `${platformLabel(paired.platform)} · 已配对`
                        : `未配对 · ${shortId(lan.deviceId)}`}
                    </Text>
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
                  {!paired && snapshot.paired && !snapshot.revoked ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`与附近设备 ${shortId(lan.deviceId)} 配对`}
                      disabled={pairingLanId !== null}
                      onPress={() => void pairLan(lan.deviceId)}
                      style={styles.inviteInlineButton}>
                      <Text style={styles.inviteInlineText}>
                        {pairingLanId === lan.deviceId ? '配对中…' : '配对'}
                      </Text>
                    </Pressable>
                  ) : null}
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

      <SasDialog
        mode="join"
        sas={lanSasRequest?.sas ?? null}
        inviterName={lanSasRequest?.inviterName ?? null}
        inviterId={lanSasRequest?.inviterId ?? null}
        onCancel={() => answerLanSas(false)}
        onConfirm={() => answerLanSas(true)}
      />
    </>
  );
}

/**
 * Phone-side inviter. The one-time code is short-lived and only kept in
 * memory; a new device on the same Wi-Fi can pair without the server.
 */
function AddDevicePanel({snapshot, embedded = false}: {snapshot: RuntimeSnapshot; embedded?: boolean}) {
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
  const candidateName =
    snapshot.pairingCandidateName?.trim() || shortId(snapshot.pairingCandidateId);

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
    <Panel style={embedded ? styles.serverSection : undefined}>
      <Text style={ui.eyebrow}>SERVER · 服务器设备管理</Text>
      <Text style={ui.sectionTitle}>服务器设备管理</Text>
      <Text style={ui.body}>
        这里管理与当前服务器的成员邀请：新设备只能通过这里的配对码加入当前服务器，在“连接服务器”入口扫描下方二维码；
        无法扫码时，可复制配对码粘贴到新设备，再核对 6 位验证码。要与附近设备直接配对，请使用“附近设备”卡片。
      </Text>
      {snapshot.phase !== 'online' ? (
        <Text style={ui.footnote}>
          {snapshot.phase === 'paused'
            ? '同步已暂停。请先在“总览”或“设置”恢复同步。'
            : '当前未连接服务器，连接后才能生成邀请配对码。'}
        </Text>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      <Button
        label={invite ? '重新生成配对码' : busy ? '正在生成…' : '生成配对码'}
        onPress={() => void create()}
        variant="primary"
        disabled={busy || snapshot.phase !== 'online'}
        style={styles.fullButton}
      />
      {invite ? (
        <View style={styles.inviteBox}>
          {invite.png && !expired ? (
            <Image
              accessibilityLabel="配对二维码"
              source={{uri: `data:image/png;base64,${invite.png}`}}
              style={styles.inviteQr}
            />
          ) : null}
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
                {`新设备「${candidateName}」正在配对，请核对 6 位验证码。`}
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
        分钟、只能使用一次，每台新设备都需要单独生成一个配对码。配对成功后，新设备会出现在已配对设备列表里，服务器恢复后会自动登记。
      </Text>
      <SasDialog
        mode="invite"
        sas={sas && !sasAcknowledged ? sas : null}
        candidateId={snapshot.pairingCandidateId}
        candidateName={snapshot.pairingCandidateName}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
    </Panel>
  );
}

export default DevicesPage;
