import { Checkbox } from '@/components/checkbox';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { formatRelativeTime, shortDeviceId } from '@/lib/format';
import type { DesktopDevice, DesktopStatus } from '@/lib/types';
import { eyebrow } from '@/lib/ui';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { Divider } from '@/components/divider';
import { Empty } from '@/components/empty';
import { Icon } from '@/components/icon';
import { Switch } from '@/components/switch';
import { Tag } from '@/components/tag';
import { Modal } from '@/components/modal';
import { CONTENT_MASK_ALL, CONTENT_TYPES, contentLabels, maskAllows } from '@/lib/content';
import { deviceAccessKinds, deviceHasLocalAccess, deviceHasServerAccess, routeSummary } from '@/lib/deviceAccess';
import { deviceIcon, devicePlatform } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

function DeviceRowMenu({
  device,
  hasLocal,
  hasServer,
  onEditPermissions,
  onUnpairLocal,
  onAskRevoke,
}: {
  device: DesktopDevice;
  hasLocal: boolean;
  hasServer: boolean;
  onEditPermissions: (device: DesktopDevice) => void;
  onUnpairLocal: (device: DesktopDevice) => void;
  onAskRevoke: (device: DesktopDevice) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const name = device.name || t('common:unnamed-device');
  const label = `${name} · ${t('pages-devices:peer-list.device-actions')}`;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <Button
        variant="text"
        size="sm"
        iconOnly
        icon="more"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((current) => !current)}
      />
      {open && (
        <div
          role="menu"
          aria-label={t('pages-devices:peer-list.device-actions')}
          className="absolute right-0 top-8 z-30 w-44 rounded-2xl border border-line bg-paper-raised p-1.5 shadow-float"
        >
          <Button
            role="menuitem"
            variant="text"
            size="sm"
            block
            align="start"
            aria-label={t('pages-devices:peer-list.manage-content-permissions-for', { 0: name })}
            onClick={() => {
              setOpen(false);
              onEditPermissions(device);
            }}
          >
            {t('pages-devices:peer-list.permissions')}
          </Button>
          {hasLocal && (
            <Button
              role="menuitem"
              variant="text"
              size="sm"
              danger
              block
              align="start"
              aria-label={t('pages-devices:peer-list.remove-lan-pairing-with', { 0: name })}
              onClick={() => {
                setOpen(false);
                onUnpairLocal(device);
              }}
            >
              {t('pages-devices:peer-list.unpair')}
            </Button>
          )}
          {hasServer && (
            <Button
              role="menuitem"
              variant="text"
              size="sm"
              danger
              block
              align="start"
              aria-label={t('pages-devices:peer-list.remove-server-access-for', { 0: name })}
              onClick={() => {
                setOpen(false);
                onAskRevoke(device);
              }}
            >
              {t('pages-devices:peer-list.remove-server-access')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function DeviceRow({
  device,
  onAskRevoke,
  onUnpairLocal,
  onEditPermissions,
  lanProbing,
  onProbeLan,
}: {
  device: DesktopDevice;
  onAskRevoke: (device: DesktopDevice) => void;
  onUnpairLocal: (device: DesktopDevice) => void;
  onEditPermissions: (device: DesktopDevice) => void;
  lanProbing: boolean;
  onProbeLan: (device: DesktopDevice) => void;
}) {
  const { t } = useTranslation();
  const accessKinds = deviceAccessKinds(device);
  const summary = routeSummary(device);
  const hasLocal = deviceHasLocalAccess(device);
  const hasServer = deviceHasServerAccess(device);
  const summaryTone =
    !device.local && summary.tone === 'on' ? 'success' : !device.local && summary.tone === 'hint' ? 'gold' : 'neutral';
  return (
    <li className="flex flex-1 flex-wrap items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-[13px] bg-vermilion-soft text-vermilion">
        <Icon name={deviceIcon(device)} size={19} />
      </span>
      <div className="min-w-[200px] flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-body font-semibold text-ink">{device.name || t('common:unnamed-device')}</p>
          {device.local && <Tag size="small">{t('common:this-device')}</Tag>}
          {!device.local && accessKinds.has('server') && (
            <Tag
              size="small"
              title={t('pages-devices:peer-list.connected-via-the-server-device-network-still-prefers-a-direct-c')}
            >
              {t('common:server-remote-access')}
            </Tag>
          )}
          {!device.local && accessKinds.has('local') && (
            <Tag size="small" title={t('pages-devices:peer-list.lan-pairing-with-this-device-is-complete')}>
              {t('pages-devices:peer-list.lan-pairing')}
            </Tag>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
          <span className="font-mono text-faint" title={device.device_id}>
            {shortDeviceId(device.device_id)}
          </span>
          <span>·</span>
          <span>{devicePlatform(device.platform)}</span>
          {!device.local && device.lan_address && (
            <>
              <span>·</span>
              <Button
                variant="link"
                size="sm"
                disabled={lanProbing}
                title={t('pages-devices:peer-list.test-lan-direct-connection')}
                aria-label={t('pages-devices:peer-list.test-lan-direct-connection-to', {
                  0: device.name || t('common:unnamed-device'),
                })}
                onClick={() => onProbeLan(device)}
              >
                {lanProbing
                  ? t('pages-devices:peer-list.checking')
                  : t('pages-devices:peer-list.test-lan-direct-connection')}
              </Button>
            </>
          )}
          {!device.local && !device.online && device.last_seen_ms > 0 && (
            <>
              <span>·</span>
              <span>
                {t('pages-devices:peer-list.last-seen')}
                {formatRelativeTime(device.last_seen_ms)}
              </span>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Tag dot tone={summaryTone}>
          {device.local ? t('common:this-device') : summary.label}
        </Tag>
        {!device.local && (
          <DeviceRowMenu
            device={device}
            hasLocal={hasLocal}
            hasServer={hasServer}
            onEditPermissions={onEditPermissions}
            onUnpairLocal={onUnpairLocal}
            onAskRevoke={onAskRevoke}
          />
        )}
      </div>
    </li>
  );
}

function ContentPermissionPanel({
  device,
  busyKey,
  onToggle,
  onToggleDirection,
  onClose,
}: {
  device: DesktopDevice;
  busyKey: string;
  onToggle: (device: DesktopDevice, type: number, direction: 'send' | 'recv') => void;
  onToggleDirection: (device: DesktopDevice, direction: 'send' | 'recv') => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const sendMask = device.send_mask ?? CONTENT_MASK_ALL;
  const recvMask = device.receive_mask ?? CONTENT_MASK_ALL;
  // The direction switch is derived from its category mask: any enabled
  // category keeps it on, and an empty mask turns it off.
  const sendEnabled = sendMask !== 0;
  const receiveEnabled = recvMask !== 0;
  const remoteRecv = device.remote_recv_mask ?? CONTENT_MASK_ALL;
  const remoteSend = device.remote_send_mask ?? CONTENT_MASK_ALL;
  return (
    <Modal
      open
      labelledBy={titleId}
      onDismiss={onClose}
      panelClassName="max-h-[88vh] w-full max-w-[760px] overflow-y-auto p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={eyebrow}>{t('pages-devices:peer-list.content-permissions-permissions')}</p>
          <h3 id={titleId} className="mt-1 font-display text-title font-semibold text-ink">
            {device.name || t('common:unnamed-device')}
          </h3>
          <p className="mt-1.5 max-w-[700px] text-caption leading-relaxed text-muted">
            {t('pages-devices:peer-list.sending-requires-both-sides-to-allow-it-if-receiving-is-turned-o')}
          </p>
        </div>
        <Button
          variant="text"
          iconOnly
          icon="close"
          aria-label={t('common:close')}
          title={t('common:close')}
          onClick={onClose}
        />
      </div>
      <div className="mt-4 grid grid-cols-[1fr_7rem_7rem] items-center gap-2 rounded-xl border border-line/70 bg-paper-deep px-3 py-2.5">
        <p className="text-caption leading-relaxed text-muted">
          {t('pages-devices:peer-list.direction-master-switches-turn-a-whole-direction-off-without-losing-the-ca')}
        </p>
        <Switch
          label={t('pages-devices:peer-list.allow-sending-to-this-device-master')}
          checked={sendEnabled}
          disabled={busyKey === `${device.device_id}:direction:send`}
          onChange={() => onToggleDirection(device, 'send')}
        />
        <Switch
          label={t('pages-devices:peer-list.allow-receiving-from-this-device-master')}
          checked={receiveEnabled}
          disabled={busyKey === `${device.device_id}:direction:recv`}
          onChange={() => onToggleDirection(device, 'recv')}
        />
      </div>
      <div className="mt-4 overflow-hidden rounded-xl border border-line/70">
        <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 bg-paper-deep px-3 py-2 text-caption font-semibold text-muted">
          <span>{t('pages-devices:peer-list.content-type')}</span>
          <span>{t('pages-devices:peer-list.send-to-it')}</span>
          <span>{t('pages-devices:peer-list.let-it-send')}</span>
        </div>
        {CONTENT_TYPES.map((item, index) => {
          const send = maskAllows(sendMask, item.mask);
          const recv = maskAllows(recvMask, item.mask);
          const remoteAllowsSend = maskAllows(remoteRecv, item.mask);
          return (
            <div
              key={item.key}
              className="grid grid-cols-[1fr_7rem_7rem] items-center gap-2 border-t border-line/60 px-3 py-2.5"
            >
              <div>
                <p className="text-body font-medium text-ink-soft">{t(item.label)}</p>
                {send && !remoteAllowsSend && (
                  <p className="mt-0.5 text-caption text-danger">
                    {t('pages-devices:peer-list.the-other-device-isnt-allowing-this-content-yet')}
                    {t(item.label)}
                  </p>
                )}
              </div>
              <Switch
                label={t('pages-devices:peer-list.allow-sending-to-this-device', { 0: t(item.label) })}
                checked={send}
                disabled={busyKey === `${device.device_id}:${index}:send`}
                onChange={() => onToggle(device, index, 'send')}
              />
              <Switch
                label={t('pages-devices:peer-list.allow-this-device-to-send', { 0: t(item.label) })}
                checked={recv}
                disabled={busyKey === `${device.device_id}:${index}:recv`}
                onChange={() => onToggle(device, index, 'recv')}
              />
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-caption leading-relaxed text-faint">
        {t('pages-devices:peer-list.the-other-devices-most-recently-declared-receive-scope')}
        {contentLabels(remoteRecv) || t('pages-devices:peer-list.none')}
        {t('pages-devices:peer-list.allowed-to-send-to-this-device')}
        {contentLabels(remoteSend) || t('pages-devices:peer-list.none')}
        {t('pages-devices:peer-list.content-already-delivered-is-not-withdrawn-when-permissions-are')}
      </p>
    </Modal>
  );
}

export interface PeerListProps {
  devices: DesktopDevice[];
  loading: boolean;
  lanDevices: DesktopStatus['lan_devices'];
  hideOffline: boolean;
  onHideOfflineChange: (value: boolean) => void;
  lanProbing: string | null;
  onProbeLan: (device: DesktopDevice) => void;
  lanScanning: boolean;
  onRescanLan: () => void;
  onEditPermissions: (device: DesktopDevice) => void;
  onAskRevoke: (device: DesktopDevice) => void;
  onUnpairLocal: (device: DesktopDevice) => void;
  pairingLAN: string | null;
  onPairLan: (lan: DesktopStatus['lan_devices'][number]) => void;
  permissionDevice: DesktopDevice | null;
  permissionBusyKey: string;
  onTogglePermission: (device: DesktopDevice, type: number, direction: 'send' | 'recv') => void;
  onToggleDirection: (device: DesktopDevice, direction: 'send' | 'recv') => void;
  onClosePermissions: () => void;
}

/** 局域网配对 + 已接入设备列表。 */
export function PeerList({
  devices,
  loading,
  lanDevices,
  hideOffline,
  onHideOfflineChange,
  lanProbing,
  onProbeLan,
  lanScanning,
  onRescanLan,
  onEditPermissions,
  onAskRevoke,
  onUnpairLocal,
  pairingLAN,
  onPairLan,
  permissionDevice,
  permissionBusyKey,
  onTogglePermission,
  onToggleDirection,
  onClosePermissions,
}: PeerListProps) {
  const { t } = useTranslation();
  const remoteDevices = devices.filter((device) => !device.local);
  const visibleDevices = hideOffline ? remoteDevices.filter((device) => device.online) : remoteDevices;

  return (
    <>
      <div className="mt-5 grid items-start gap-4 xl:grid-cols-[minmax(0,1.13fr)_minmax(0,0.87fr)]" aria-busy={loading}>
        <Card
          className="flex min-w-0 flex-col"
          eyebrow={t('pages-devices:peer-list.peers-device-list')}
          title={
            <span className="inline-flex items-center gap-2.5">
              {t('pages-devices:peer-list.paired-devices')}
              <Tag aria-hidden="true" size="medium" shape="circle">
                {hideOffline ? visibleDevices.length : remoteDevices.length}
              </Tag>
            </span>
          }
          extra={
            <Checkbox
              className="items-center whitespace-nowrap text-caption text-muted"
              checked={hideOffline}
              onChange={(event) => onHideOfflineChange(event.target.checked)}
            >
              {t('pages-devices:peer-list.hide-offline-devices')}
            </Checkbox>
          }
        >
          {remoteDevices.length === 0 ? (
            <Empty
              className="flex-1"
              illustration="devices"
              title={t('pages-devices:peer-list.no-other-devices-yet')}
              description={t(
                'pages-devices:peer-list.this-device-is-ready-to-use-to-sync-with-other-devices-pair-a-ne',
              )}
            />
          ) : visibleDevices.length === 0 ? (
            <Empty
              className="flex-1"
              illustration="devices"
              title={t('pages-devices:peer-list.no-other-devices-are-online')}
              description={t('pages-devices:peer-list.offline-devices-are-still-kept-turn-off-the-filter-to-see-them')}
            >
              <Button onClick={() => onHideOfflineChange(false)}>
                {t('pages-devices:peer-list.show-offline-devices')}
              </Button>
            </Empty>
          ) : (
            <ul className="flex flex-1 flex-col">
              {visibleDevices.map((device, index) => (
                <Fragment key={device.device_id}>
                  {index > 0 ? <Divider spacing="small" /> : null}
                  <DeviceRow
                    device={device}
                    lanProbing={lanProbing === device.device_id}
                    onProbeLan={onProbeLan}
                    onEditPermissions={onEditPermissions}
                    onAskRevoke={onAskRevoke}
                    onUnpairLocal={onUnpairLocal}
                  />
                </Fragment>
              ))}
            </ul>
          )}
        </Card>

        <Card
          className="flex min-w-0 flex-col"
          aria-labelledby="lan-devices-title"
          eyebrow={t('pages-devices:peer-list.local-lan')}
          titleId="lan-devices-title"
          title={
            <span className="inline-flex items-center gap-2.5">
              {t('pages-devices:peer-list.nearby-devices')}
              <Tag aria-hidden="true" size="medium" shape="circle">
                {lanDevices.length}
              </Tag>
            </span>
          }
          extra={
            <Button icon="refresh" loading={lanScanning} onClick={onRescanLan}>
              {lanScanning ? t('pages-devices:peer-list.scanning') : t('pages-devices:peer-list.scan-again')}
            </Button>
          }
        >
          {lanDevices.length === 0 ? (
            <Empty
              className="flex-1"
              illustration="devices"
              title={t('pages-devices:peer-list.no-lan-devices-found')}
              description={t('pages-devices:peer-list.make-sure-the-other-device-has-necto-open-and-is-on-the-same-wi')}
            />
          ) : (
            <ul className="flex flex-1 flex-col" aria-label={t('pages-devices:peer-list.lan-device-list')}>
              {lanDevices.map((lan, index) => {
                const existing = devices.find((device) => !device.local && device.device_id === lan.device_id);
                const hasLocal = deviceHasLocalAccess(existing);
                const paired = Boolean(existing);
                const accessLabel = hasLocal
                  ? t('pages-devices:peer-list.paired')
                  : paired
                    ? t('pages-devices:peer-list.connected-via-server')
                    : t('pages-devices:peer-list.not-paired');
                const labelTone = hasLocal ? 'success' : paired ? 'neutral' : 'gold';
                return (
                  <Fragment key={lan.device_id}>
                    {index > 0 ? <Divider spacing="small" /> : null}
                    <li className="flex flex-1 flex-wrap items-center gap-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-[13px] bg-vermilion-soft text-vermilion">
                        <Icon name={existing ? deviceIcon(existing) : 'devices'} size={19} />
                      </span>
                      <div className="min-w-[200px] flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-body font-semibold text-ink">
                            {existing?.name || lan.name?.trim() || t('common:unnamed-device')}
                          </p>
                          <Tag size="small" tone={labelTone}>
                            {accessLabel}
                          </Tag>
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
                          {existing ? (
                            <>
                              <span>{devicePlatform(existing.platform)}</span>
                              <span aria-hidden="true">·</span>
                            </>
                          ) : null}
                          <span className="font-mono text-faint">{shortDeviceId(lan.device_id)}</span>
                        </p>
                      </div>
                      {!hasLocal && (
                        <Button
                          size="sm"
                          disabled={pairingLAN !== null}
                          loading={pairingLAN === lan.device_id}
                          onClick={() => onPairLan(lan)}
                          aria-label={t('pages-devices:peer-list.pair-with-device-over-the-lan', {
                            0: shortDeviceId(lan.device_id),
                          })}
                        >
                          {pairingLAN === lan.device_id
                            ? t('pages-devices:peer-list.pairing')
                            : t('pages-devices:peer-list.pair')}
                        </Button>
                      )}
                    </li>
                  </Fragment>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
      {permissionDevice && (
        <ContentPermissionPanel
          device={permissionDevice}
          busyKey={permissionBusyKey}
          onToggle={onTogglePermission}
          onToggleDirection={onToggleDirection}
          onClose={onClosePermissions}
        />
      )}
    </>
  );
}
