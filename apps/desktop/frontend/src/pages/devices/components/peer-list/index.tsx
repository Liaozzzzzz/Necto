import { Checkbox } from '@/components/checkbox';
import { useId } from 'react';
import { formatRelativeTime, shortDeviceId } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopDevice, DesktopStatus } from '@/lib/types';
import { buttonSecondary, eyebrow, panel } from '@/lib/ui';
import { Icon } from '@/components/icon';
import { Modal } from '@/components/modal';
import { CONTENT_MASK_ALL, CONTENT_TYPES, contentLabels, maskAllows } from '@/lib/content';
import { deviceAccessKinds, deviceHasLocalAccess, deviceHasServerAccess, routeSummary } from '@/lib/deviceAccess';
import { deviceIcon, devicePlatform } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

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
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-line/70 bg-paper/65 px-4 py-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-pine-700">
        <Icon name={deviceIcon(device)} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-body font-semibold text-ink-soft">{device.name || t('common:unnamed-device')}</p>
          {device.local && (
            <span className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-caption font-medium text-muted">
              {t('common:this-device')}
            </span>
          )}
          {!device.local && accessKinds.has('server') && (
            <span
              className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-caption font-medium text-muted"
              title={t('pages-devices:peer-list.connected-via-the-server-device-network-still-prefers-a-direct-c')}
            >
              {t('common:server-remote-access')}
            </span>
          )}
          {!device.local && accessKinds.has('local') && (
            <span
              className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-caption font-medium text-muted"
              title={t('pages-devices:peer-list.lan-pairing-with-this-device-is-complete')}
            >
              {t('pages-devices:peer-list.lan-pairing')}
            </span>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-caption text-faint">
          <span title={device.device_id}>{shortDeviceId(device.device_id)}</span>
          <span>·</span>
          <span>{devicePlatform(device.platform)}</span>
          {!device.local && device.lan_address && (
            <>
              <span>·</span>
              <button
                type="button"
                className="text-moss underline decoration-dotted underline-offset-2 hover:text-pine-700 disabled:opacity-50"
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
              </button>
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
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-caption font-semibold',
          !device.local && summary.tone === 'on'
            ? 'bg-moss-soft text-moss'
            : !device.local && summary.tone === 'hint'
              ? 'bg-gold-soft/60 text-gold'
              : 'bg-paper-deep text-muted',
        )}
      >
        <span
          className={cn(
            'size-1.5 rounded-full',
            !device.local && summary.tone === 'on'
              ? 'bg-moss'
              : !device.local && summary.tone === 'hint'
                ? 'bg-gold'
                : 'bg-faint',
          )}
        />
        {device.local ? t('common:this-device') : summary.label}
      </span>
      {!device.local && (
        <>
          <button
            type="button"
            className="shrink-0 rounded-lg border border-line px-2 py-1 text-caption font-medium text-ink-soft transition hover:bg-paper-deep"
            onClick={() => onEditPermissions(device)}
            aria-label={t('pages-devices:peer-list.manage-content-permissions-for', {
              0: device.name || t('common:unnamed-device'),
            })}
          >
            {t('pages-devices:peer-list.permissions')}
          </button>
          {hasLocal && (
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-caption font-medium text-danger transition hover:bg-danger-soft"
              onClick={() => onUnpairLocal(device)}
              aria-label={t('pages-devices:peer-list.remove-lan-pairing-with', {
                0: device.name || t('common:unnamed-device'),
              })}
            >
              {t('pages-devices:peer-list.unpair')}
            </button>
          )}
          {hasServer && (
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-caption font-medium text-danger transition hover:bg-danger-soft"
              onClick={() => onAskRevoke(device)}
              aria-label={t('pages-devices:peer-list.remove-server-access-for', {
                0: device.name || t('common:unnamed-device'),
              })}
            >
              {t('pages-devices:peer-list.remove-server-access')}
            </button>
          )}
        </>
      )}
    </li>
  );
}

function PermissionSwitch({
  label,
  checked,
  disabled,
  onClick,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'rounded-full px-2.5 py-1 text-caption font-semibold transition disabled:opacity-50',
        checked ? 'bg-moss-soft text-moss' : 'bg-paper-deep text-muted',
      )}
    >
      {checked ? t('pages-devices:peer-list.allow') : t('common:close')}
    </button>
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
        <button
          type="button"
          className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-paper-raised text-muted transition hover:bg-paper hover:text-ink"
          aria-label={t('common:close')}
          title={t('common:close')}
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="mt-4 grid grid-cols-[1fr_7rem_7rem] items-center gap-2 rounded-xl border border-line/70 bg-paper-deep px-3 py-2.5">
        <p className="text-caption leading-relaxed text-muted">
          {t('pages-devices:peer-list.direction-master-switches-turn-a-whole-direction-off-without-losing-the-ca')}
        </p>
        <PermissionSwitch
          label={t('pages-devices:peer-list.allow-sending-to-this-device-master')}
          checked={sendEnabled}
          disabled={busyKey === `${device.device_id}:direction:send`}
          onClick={() => onToggleDirection(device, 'send')}
        />
        <PermissionSwitch
          label={t('pages-devices:peer-list.allow-receiving-from-this-device-master')}
          checked={receiveEnabled}
          disabled={busyKey === `${device.device_id}:direction:recv`}
          onClick={() => onToggleDirection(device, 'recv')}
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
              <PermissionSwitch
                label={t('pages-devices:peer-list.allow-sending-to-this-device', { 0: t(item.label) })}
                checked={send}
                disabled={busyKey === `${device.device_id}:${index}:send`}
                onClick={() => onToggle(device, index, 'send')}
              />
              <PermissionSwitch
                label={t('pages-devices:peer-list.allow-this-device-to-send', { 0: t(item.label) })}
                checked={recv}
                disabled={busyKey === `${device.device_id}:${index}:recv`}
                onClick={() => onToggle(device, index, 'recv')}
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
      <section className={cn(panel, 'mt-5 overflow-hidden')} aria-labelledby="lan-devices-title">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>{t('pages-devices:peer-list.local-lan')}</p>
            <h2
              id="lan-devices-title"
              className="mt-1 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
            >
              {t('pages-devices:peer-list.lan-pairing')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={buttonSecondary} disabled={lanScanning} onClick={onRescanLan}>
              <Icon name="refresh" size={13} className={lanScanning ? 'animate-spin' : ''} />
              {lanScanning ? t('pages-devices:peer-list.scanning') : t('pages-devices:peer-list.scan-again')}
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-caption text-muted">
              <Icon name="devices" size={12} />
              {t('pages-devices:peer-list.discovered')} {lanDevices.length} {t('common:unit-devices')}
            </span>
          </div>
        </div>
        <div className="px-5 py-5">
          <p className="max-w-[760px] text-caption leading-relaxed text-muted">
            {t('pages-devices:peer-list.nearby-devices-on-the-same-wi-fi-with-necto-open-are-listed-here')}
          </p>
          {lanDevices.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-6 text-center">
              <p className="font-semibold text-ink-soft">{t('pages-devices:peer-list.no-lan-devices-found')}</p>
              <p className="mx-auto mt-1.5 max-w-[520px] text-caption leading-relaxed text-muted">
                {t('pages-devices:peer-list.make-sure-the-other-device-has-necto-open-and-is-on-the-same-wi')}
              </p>
            </div>
          ) : (
            <ul className="mt-4 grid gap-2.5 md:grid-cols-2" aria-label={t('pages-devices:peer-list.lan-device-list')}>
              {lanDevices.map((lan) => {
                const existing = devices.find((device) => !device.local && device.device_id === lan.device_id);
                const hasLocal = deviceHasLocalAccess(existing);
                const paired = Boolean(existing);
                const accessLabel = hasLocal
                  ? t('pages-devices:peer-list.paired')
                  : paired
                    ? t('pages-devices:peer-list.connected-via-server')
                    : t('pages-devices:peer-list.not-paired');
                return (
                  <li
                    key={lan.device_id}
                    className="flex min-w-0 items-center gap-3 rounded-2xl border border-line/70 bg-paper/65 px-4 py-3.5"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-pine-700">
                      <Icon name={existing ? deviceIcon(existing) : 'devices'} size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-body font-semibold text-ink-soft">
                          {existing?.name || lan.name?.trim() || t('pages-devices:peer-list.nearby-devices')}
                        </p>
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-caption font-medium',
                            paired
                              ? 'border-moss/20 bg-moss-soft/60 text-moss'
                              : 'border-line bg-paper-raised text-muted',
                          )}
                        >
                          {accessLabel}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-caption text-faint">
                        {existing ? `${devicePlatform(existing.platform)} · ` : ''}
                        {shortDeviceId(lan.device_id)}
                      </p>
                    </div>
                    {!hasLocal && (
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-line px-2.5 py-1.5 text-caption font-medium text-ink-soft transition hover:bg-paper-deep disabled:opacity-50"
                        disabled={pairingLAN !== null}
                        onClick={() => onPairLan(lan)}
                        aria-label={t('pages-devices:peer-list.pair-with-device-over-the-lan', {
                          0: shortDeviceId(lan.device_id),
                        })}
                      >
                        {pairingLAN === lan.device_id
                          ? t('pages-devices:peer-list.pairing')
                          : t('pages-devices:peer-list.pair')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-3 text-caption leading-relaxed text-faint">
            {t('pages-devices:peer-list.the-list-updates-automatically-with-lan-discovery-on-the-current')}
          </p>
        </div>
      </section>

      <section className={cn(panel, 'mt-5 overflow-hidden')}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>{t('pages-devices:peer-list.peers-device-list')}</p>
            <h2 className="mt-1 font-display text-heading font-semibold tracking-[-0.025em] text-ink">
              {remoteDevices.length > 0
                ? hideOffline
                  ? t('pages-devices:peer-list.showing-of-devices', {
                      count: remoteDevices.length,
                      0: visibleDevices.length,
                      1: remoteDevices.length,
                    })
                  : t('pages-devices:peer-list.devices', { count: remoteDevices.length, 0: remoteDevices.length })
                : loading
                  ? t('pages-devices:peer-list.reading')
                  : t('pages-devices:peer-list.no-devices-yet')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-caption text-muted">
              <Icon name="shield" size={12} />
              {remoteDevices.length > 0
                ? t('pages-devices:peer-list.end-to-end-encrypted')
                : t('pages-devices:peer-list.available-after-you-connect-a-device')}
            </span>
            <Checkbox
              className="items-center whitespace-nowrap rounded-full border border-line bg-paper px-3 py-1"
              checked={hideOffline}
              onChange={(event) => onHideOfflineChange(event.target.checked)}
            >
              {t('pages-devices:peer-list.hide-offline-devices')}
            </Checkbox>
          </div>
        </div>
        <div className="px-5 py-5">
          <p className="mb-4 max-w-[760px] text-caption leading-relaxed text-muted">
            {t('pages-devices:peer-list.the-badge-beside-each-device-shows-its')}
            <strong className="font-semibold text-ink-soft">{t('pages-devices:peer-list.connection-source')}</strong>
            {t('pages-devices:peer-list.lan-pairing-or-server-remote-access-each-device-below-shows-its')}
          </p>
          {remoteDevices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-paper-deep text-muted">
                <Icon name="devices" size={25} />
              </span>
              <p className="mt-4 font-display text-title font-semibold text-ink">
                {t('pages-devices:peer-list.no-other-devices-yet')}
              </p>
              <p className="mt-1.5 max-w-[400px] text-caption leading-relaxed text-muted">
                {t('pages-devices:peer-list.this-device-is-ready-to-use-to-sync-with-other-devices-pair-a-ne')}
              </p>
            </div>
          ) : visibleDevices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
              <p className="font-display text-title font-semibold text-ink">
                {t('pages-devices:peer-list.no-other-devices-are-online')}
              </p>
              <p className="mt-1.5 text-caption text-muted">
                {t('pages-devices:peer-list.offline-devices-are-still-kept-turn-off-the-filter-to-see-them')}
              </p>
              <button type="button" className={cn(buttonSecondary, 'mt-4')} onClick={() => onHideOfflineChange(false)}>
                {t('pages-devices:peer-list.show-offline-devices')}
              </button>
            </div>
          ) : (
            <ul className="grid gap-2.5 md:grid-cols-2">
              {visibleDevices.map((device) => (
                <DeviceRow
                  key={device.device_id}
                  device={device}
                  lanProbing={lanProbing === device.device_id}
                  onProbeLan={onProbeLan}
                  onEditPermissions={onEditPermissions}
                  onAskRevoke={onAskRevoke}
                  onUnpairLocal={onUnpairLocal}
                />
              ))}
            </ul>
          )}
          {permissionDevice && (
            <ContentPermissionPanel
              device={permissionDevice}
              busyKey={permissionBusyKey}
              onToggle={onTogglePermission}
              onToggleDirection={onToggleDirection}
              onClose={onClosePermissions}
            />
          )}
        </div>
      </section>
    </>
  );
}
