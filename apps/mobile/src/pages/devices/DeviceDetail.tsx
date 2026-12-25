import React, {useEffect, useState} from 'react';
import {Pressable, Text, View} from 'react-native';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import {ContentMaskAll, ContentType} from '@necto/core-ts';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  Button,
  Chevron,
  ConfirmDialog,
  EmptyState,
  PageScroll,
  PageHeading,
  Panel,
  useAppToast,
} from '@/components';
import {C} from '@/constants/theme';
import {useConnectedSnapshot} from '@/connected-context';
import type {RootStackParamList} from '@/types';
import {
  errorText,
  formatBytes,
  formatDateTime,
  hexOf,
  platformLabel,
  shortId,
} from '@/utils';
import {ui} from '@/styles/common.styles';
import {InfoRow} from '@/pages/settings/components/info-row';
import styles from './DeviceDetail.styles';

const CONTENT_CATEGORIES: Array<{type: number; label: string}> = [
  {type: ContentType.Text, label: '文本'},
  {type: ContentType.Link, label: '链接'},
  {type: ContentType.HTML, label: 'HTML'},
  {type: ContentType.RichText, label: '富文本'},
  {type: ContentType.Image, label: '图片'},
  {type: ContentType.File, label: '文件'},
  {type: ContentType.Color, label: '颜色'},
];

function maskAllows(mask: number, type: number): boolean {
  return ((mask >>> type) & 1) === 1;
}

function BackButton({onPress}: {onPress: () => void}) {
  return (
    <View style={styles.backRow}>
      <Button
        label="返回设备"
        variant="ghost"
        compact
        accessibilityLabel="返回设备列表"
        icon={<Chevron direction="left" color={C.accent} size={6} />}
        onPress={onPress}
      />
    </View>
  );
}

function Stat({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text
        style={[styles.statValue, accent && styles.statValueAccent]}
        numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

/**
 * Device detail: live presence, identity/platform metadata and the per-device
 * slice of history that can be derived on this phone.
 */
export function DeviceDetail({
  snapshot,
  deviceId,
  lanAddress = null,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  deviceId: string;
  lanAddress?: string | null;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [removeMode, setRemoveMode] = useState<'server' | 'local' | null>(null);
  const [removing, setRemoving] = useState(false);
  const id = deviceId.toLowerCase();
  const peerPermission = snapshot.peerPermissions?.[id];
  const sendEnabled = peerPermission?.sendEnabled !== false;
  const recvEnabled = peerPermission?.recvEnabled !== false;
  const [sendAllowed, setSendAllowed] = useState(sendEnabled);
  const [recvAllowed, setRecvAllowed] = useState(recvEnabled);
  const [syncBusy, setSyncBusy] = useState<'send' | 'recv' | null>(null);
  const [categoryBusy, setCategoryBusy] = useState<string | null>(null);

  useEffect(() => {
    setSendAllowed(sendEnabled);
    setRecvAllowed(recvEnabled);
  }, [sendEnabled, recvEnabled]);

  const device = snapshot.devices.find(
    candidate => hexOf(candidate.deviceId) === id,
  );

  if (!device) {
    return (
      <>
        <BackButton onPress={onBack} />
        <PageHeading
          eyebrow="DEVICES · 设备详情"
          title="设备详情"
          description="查看这台设备的状态、信息和同步统计。"
        />
        <Panel>
          <EmptyState
            glyph="○"
            title="这台设备已经不在设备列表中。"
            description="它可能已被移出设备网络，请返回设备列表查看其他设备。"
          />
        </Panel>
      </>
    );
  }

  const name = device.name || shortId(id);
  const prefix = id.slice(0, 8);
  const received = snapshot.history.filter(
    entry =>
      entry.direction === 'in' && entry.from?.toLowerCase().startsWith(prefix),
  );
  const clipboardCount = received.filter(entry => entry.kind === 'text').length;
  const files = received.filter(entry => entry.kind === 'file');
  const fileBytes = files.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  const lastAtMs = received.reduce(
    (latest, entry) => Math.max(latest, entry.atMs),
    0,
  );
  const connections = snapshot.deviceConnections?.[id];
  const canRemoveServer = connections
    ? connections.shared
    : snapshot.localOnly !== true;
  const canRemoveLocal = connections
    ? connections.local
    : snapshot.localOnly === true;
  const lanHint = lanAddress?.trim() || null;
  const statusText = device.online ? '在线' : lanHint ? '局域网可连接' : '离线';
  const statusColor = device.online ? C.accent : lanHint ? C.gold : C.muted;
  // Missing rows inherit the global default. Both masks in a row are the
  // effective per-device values after the direction switch is applied.
  const effectiveSendMask = peerPermission
    ? sendEnabled
      ? peerPermission.customSendMask ?? peerPermission.sendMask
      : 0
    : snapshot.syncPermissions?.sendMask ?? ContentMaskAll;
  const effectiveRecvMask = peerPermission
    ? recvEnabled
      ? peerPermission.customRecvMask ?? peerPermission.recvMask
      : 0
    : snapshot.syncPermissions?.recvMask ?? ContentMaskAll;
  const remoteRecvMask = peerPermission?.remoteRecvMask ?? ContentMaskAll;

  const toggleCategory = async (direction: 'send' | 'recv', type: number) => {
    const key = `${direction}:${type}`;
    if (categoryBusy !== null) return;
    const current =
      direction === 'send'
        ? maskAllows(effectiveSendMask, type)
        : maskAllows(effectiveRecvMask, type);
    setCategoryBusy(key);
    try {
      await runtime.setPeerContentPermission(id, direction, type, !current);
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setCategoryBusy(null);
    }
  };

  const toggleDeviceSync = async (direction: 'send' | 'recv') => {
    if (syncBusy !== null) return;
    setSyncBusy(direction);
    try {
      if (direction === 'send') {
        const next = !sendAllowed;
        await runtime.setPeerSyncControl(id, {sendEnabled: next});
        setSendAllowed(next);
        showToast(next ? '已允许发送到这台设备。' : '已关闭发送到这台设备。');
      } else {
        const next = !recvAllowed;
        await runtime.setPeerSyncControl(id, {recvEnabled: next});
        setRecvAllowed(next);
        showToast(
          next
            ? '已允许接收来自这台设备的数据。'
            : '已关闭接收来自这台设备的数据。',
        );
      }
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSyncBusy(null);
    }
  };

  const remove = async () => {
    if (removing || !removeMode) return;
    setRemoving(true);
    try {
      if (removeMode === 'server') await runtime.removeServerAccess(id);
      else await runtime.unpairLocalDevice(id);
      const mode = removeMode;
      setRemoveMode(null);
      showToast(
        mode === 'server'
          ? `已移除 ${name} 的服务器访问${
              canRemoveLocal ? '；局域网直连仍保留。' : '。'
            }`
          : `已解除与 ${name} 的局域网直连。`,
      );
      onBack();
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <>
      <BackButton onPress={onBack} />
      <PageHeading
        eyebrow="DEVICES · 设备详情"
        title={name}
        description="查看这台设备的状态、信息和同步统计。"
      />

      <Panel>
        <Text style={ui.eyebrow}>STATUS · 设备状态</Text>
        <View style={styles.statusRow}>
          <View style={[styles.statusDot, {backgroundColor: statusColor}]} />
          <Text style={[styles.statusText, {color: statusColor}]}>
            {statusText}
          </Text>
        </View>
        <Text style={ui.body}>
          {device.online
            ? '当前至少有一条可用连接。'
            : lanHint
            ? '已在当前 Wi-Fi 发现这台设备，可通过局域网直连。'
            : '当前未检测到活跃连接，也未在当前 Wi-Fi 发现这台设备。'}
        </Text>
        <InfoRow label="设备名称" value={name} />
        <InfoRow label="平台" value={platformLabel(device.platform)} />
        <InfoRow label="设备 ID" value={id} mono last />
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>SYNC CONTROL · 同步控制</Text>
        <Text style={ui.sectionTitle}>与这台设备的同步</Text>
        <Text style={ui.body}>
          分开控制是否向这台设备发送内容、是否接收这台设备发来的内容；下面是按内容类别细分的设备级权限。全局默认在“设置
          → 同步权限”中调整。
        </Text>
        <View style={styles.controlRow}>
          <View style={styles.flex}>
            <Text style={styles.controlTitle}>发送到该设备</Text>
            <Text style={styles.controlDescription}>
              允许向这台设备发送剪贴板和文件
            </Text>
          </View>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="允许发送到该设备"
            accessibilityState={{
              checked: sendAllowed,
              disabled: syncBusy !== null,
            }}
            disabled={syncBusy !== null}
            onPress={() => void toggleDeviceSync('send')}
            style={[
              styles.controlToggle,
              sendAllowed && styles.controlToggleOn,
            ]}>
            <Text
              style={[
                styles.controlToggleText,
                sendAllowed && styles.controlToggleTextOn,
              ]}>
              {sendAllowed ? '允许' : '关闭'}
            </Text>
          </Pressable>
        </View>
        <View style={styles.controlRow}>
          <View style={styles.flex}>
            <Text style={styles.controlTitle}>接收来自该设备的同步数据</Text>
            <Text style={styles.controlDescription}>
              接收并保存这台设备发来的剪贴板和文件
            </Text>
          </View>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="允许接收来自该设备的同步数据"
            accessibilityState={{
              checked: recvAllowed,
              disabled: syncBusy !== null,
            }}
            disabled={syncBusy !== null}
            onPress={() => void toggleDeviceSync('recv')}
            style={[
              styles.controlToggle,
              recvAllowed && styles.controlToggleOn,
            ]}>
            <Text
              style={[
                styles.controlToggleText,
                recvAllowed && styles.controlToggleTextOn,
              ]}>
              {recvAllowed ? '允许' : '关闭'}
            </Text>
          </Pressable>
        </View>
        <View style={styles.matrix}>
          <View style={styles.matrixHead}>
            <Text style={[styles.matrixHeadText, styles.matrixLabel]}>
              内容类别
            </Text>
            <Text style={styles.matrixHeadText}>向它发送</Text>
            <Text style={styles.matrixHeadText}>允许它发来</Text>
          </View>
          {CONTENT_CATEGORIES.map(category => {
            const canSend = maskAllows(effectiveSendMask, category.type);
            const canReceive = maskAllows(effectiveRecvMask, category.type);
            const remoteAllows = maskAllows(remoteRecvMask, category.type);
            return (
              <View key={category.type} style={styles.matrixRow}>
                <View style={styles.matrixLabel}>
                  <Text style={styles.matrixLabelText}>{category.label}</Text>
                  {canSend && !remoteAllows ? (
                    <Text style={styles.matrixHint}>
                      对方未允许接收{category.label}
                    </Text>
                  ) : null}
                </View>
                {(['send', 'recv'] as const).map(direction => {
                  const checked = direction === 'send' ? canSend : canReceive;
                  const busy = categoryBusy === `${direction}:${category.type}`;
                  return (
                    <Pressable
                      key={direction}
                      accessibilityRole="switch"
                      accessibilityLabel={`${
                        direction === 'send'
                          ? '允许向该设备发送'
                          : '允许该设备发来'
                      }${category.label}`}
                      accessibilityState={{
                        checked,
                        disabled: categoryBusy !== null,
                      }}
                      disabled={categoryBusy !== null}
                      onPress={() =>
                        void toggleCategory(direction, category.type)
                      }
                      style={[
                        styles.matrixToggle,
                        checked && styles.controlToggleOn,
                        busy && styles.matrixToggleBusy,
                      ]}>
                      <Text
                        style={[
                          styles.controlToggleText,
                          checked && styles.controlToggleTextOn,
                        ]}>
                        {checked ? '允许' : '关闭'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            );
          })}
        </View>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>SYNC · 同步数据</Text>
        <Text style={ui.sectionTitle}>来自这台设备的记录</Text>
        <View style={styles.statGrid}>
          <Stat label="收到剪贴板" value={`${clipboardCount} 条`} />
          <Stat label="收到文件" value={`${files.length} 个`} />
          <Stat
            label="文件总大小"
            value={files.length > 0 ? formatBytes(fileBytes) : '—'}
            accent
          />
          <Stat
            label="最近同步"
            value={lastAtMs > 0 ? formatDateTime(lastAtMs) : '暂无记录'}
          />
        </View>
        <Text style={ui.footnote}>
          统计来自本机当前保留的同步历史，仅包含从这台设备收到的内容。
        </Text>
      </Panel>

      <Text style={ui.footnote}>
        是否可以向所有设备发送或接收剪贴板、文件，统一在「设置 →
        同步权限」中配置。
      </Text>

      {canRemoveServer ? (
        <Button
          label="移除服务器访问"
          variant="danger"
          onPress={() => setRemoveMode('server')}
          style={styles.removeButton}
        />
      ) : null}
      {canRemoveLocal ? (
        <Button
          label="解除局域网直连"
          variant="danger"
          onPress={() => setRemoveMode('local')}
          style={styles.removeButton}
        />
      ) : null}

      <ConfirmDialog
        visible={removeMode !== null}
        title={
          removeMode === 'server'
            ? `移除 ${name} 的服务器访问？`
            : `解除与 ${name} 的局域网直连？`
        }
        description={
          removeMode === 'server'
            ? '该设备将无法再通过服务器访问本机内容，服务器设备网络密钥会更新。同一设备的局域网直连不受影响，仍需单独解除。已经收到的内容不会被远程擦除。此操作无法撤销。'
            : '只会解除这台手机与该设备之间的局域网直连，并删除该本地配对；服务器设备网络及其他配对不受影响。已经收到的内容不会被远程擦除。此操作无法撤销。'
        }
        confirmLabel={removing ? '正在移除…' : '确认移除'}
        busy={removing}
        onConfirm={() => void remove()}
        onCancel={() => {
          if (!removing) setRemoveMode(null);
        }}
      />
    </>
  );
}

export function DeviceDetailScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'DeviceDetail'>) {
  const snapshot = useConnectedSnapshot();
  return (
    <PageScroll>
      <DeviceDetail
        snapshot={snapshot}
        deviceId={route.params.deviceId}
        lanAddress={route.params.lanAddress}
        onBack={() => navigation.goBack()}
      />
    </PageScroll>
  );
}

export default DeviceDetail;
