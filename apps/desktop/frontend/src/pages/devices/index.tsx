import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { desktop, errorText } from '@/lib/bridge';
import { shortDeviceId } from '@/lib/format';
import type {
  DesktopDevice,
  DesktopInvitation,
  DesktopPairRequest,
  DesktopPairingPending,
  DesktopStatus,
  ToastTone,
} from '@/lib/types';
import { PageHeader } from '@/components/page-header';
import { Icon } from '@/components/icon';
import { cn } from '@/lib/cn';
import { CONTENT_MASK_ALL } from '@/lib/content';
import { deviceHasServerAccess } from '@/lib/deviceAccess';
import { LocalDeviceCard } from '@/pages/devices/components/local-device-card';
import { PairDialogs } from '@/pages/devices/components/pair-dialogs';
import { PeerList } from '@/pages/devices/components/peer-list';
import { ServerPanel } from '@/pages/devices/components/server-panel';
import { pairingSasKey, type PendingSecurityAction } from '@/pages/devices/utils/deviceMeta';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface DevicesPageProps {
  status: DesktopStatus;
  onRefreshStatus: () => void | Promise<void>;
  onToast: (message: string, tone?: ToastTone) => void;
}

export function DevicesPage({ status, onRefreshStatus, onToast }: DevicesPageProps) {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<DesktopDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [uri, setUri] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinSas, setJoinSas] = useState<string | null>(null);
  const [joinInviterName, setJoinInviterName] = useState<string | null>(null);
  const [joinViaInvitation, setJoinViaInvitation] = useState(false);
  const [joinConfirmBusy, setJoinConfirmBusy] = useState(false);
  const [invite, setInvite] = useState<DesktopInvitation | null>(null);
  const [inviteScope, setInviteScope] = useState<'server' | 'local' | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [localInviteBusy, setLocalInviteBusy] = useState(false);
  const [localQrOpen, setLocalQrOpen] = useState(false);
  const [pairingLAN, setPairingLAN] = useState<string | null>(null);
  const [pending, setPending] = useState<DesktopPairingPending[]>([]);
  const [pairRequests, setPairRequests] = useState<DesktopPairRequest[]>([]);
  const [pairRequestBusy, setPairRequestBusy] = useState(false);
  const [acknowledgedSas, setAcknowledgedSas] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [securityAction, setSecurityAction] = useState<PendingSecurityAction | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [hideOffline, setHideOffline] = useState(() => {
    try {
      return window.localStorage.getItem('necto.hideOffline') === '1';
    } catch {
      return false;
    }
  });
  const [lanProbing, setLanProbing] = useState<string | null>(null);
  const [lanScanning, setLanScanning] = useState(false);
  const [permissionDeviceID, setPermissionDeviceID] = useState<string | null>(null);
  const [permissionBusyKey, setPermissionBusyKey] = useState('');
  const [activeTab, setActiveTab] = useState<'devices' | 'network'>('devices');
  const baselineCount = useRef(0);
  const pendingSeen = useRef(false);
  const emptyPendingPolls = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem('necto.hideOffline', hideOffline ? '1' : '0');
    } catch {
      // A private WebView may refuse localStorage; the view filter still works
      // for this run, it just will not be remembered.
    }
  }, [hideOffline]);

  const loadDevices = useCallback(async () => {
    try {
      const next = await desktop.getDevices();
      setDevices(next);
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices, status.paired, status.online]);

  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const next = await desktop.pendingPairRequests();
        if (!stopped) setPairRequests(next);
      } catch {
        // A transient runtime error must not leave a stale approval prompt.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [status.paired]);

  async function answerPairRequest(accept: boolean) {
    const request = pairRequests[0];
    if (!request || pairRequestBusy) return;
    setPairRequestBusy(true);
    try {
      await desktop.answerPairRequest(request.device_id, accept);
      setPairRequests((current) => current.filter((item) => item.device_id !== request.device_id));
      onToast(
        accept
          ? t('pages-devices-page:allowed-the-pairing-request-from', {
              0: request.name || shortDeviceId(request.device_id),
            })
          : t('pages-devices-page:pairing-request-declined'),
        accept ? 'success' : 'info',
      );
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setPairRequestBusy(false);
    }
  }

  useEffect(() => {
    // JoinHub blocks while the user compares this SAS. The native Windows
    // message box ignores custom button labels, so this modal lives in the app.
    return desktop.onPairingJoinSas((sas, inviterName) => {
      setJoinConfirmBusy(false);
      setJoinSas(sas);
      setJoinInviterName(inviterName ?? null);
    });
  }, []);

  const probeLan = useCallback(
    async (device: DesktopDevice) => {
      if (!device.lan_address) return;
      setLanProbing(device.device_id);
      try {
        const reachable = await desktop.probeLanPeer(device.device_id);
        onToast(
          reachable
            ? t('pages-devices-page:lan-direct-connection-succeeded', { 0: device.name || t('common:unnamed-device') })
            : t('pages-devices-page:lan-direct-check-failed', { 0: device.name || t('common:unnamed-device') }),
          reachable ? 'success' : 'danger',
        );
      } catch (caught) {
        onToast(t('pages-devices-page:lan-direct-connection-failed', { 0: errorText(caught) }), 'danger');
      } finally {
        setLanProbing(null);
      }
    },
    [onToast, t],
  );

  async function rescanLan() {
    if (lanScanning) return;
    setLanScanning(true);
    try {
      await desktop.scanLanDevices();
      await loadDevices();
      await onRefreshStatus();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setLanScanning(false);
    }
  }

  useEffect(() => {
    const offDevices = desktop.onDevicesChanged(() => {
      void loadDevices();
      void onRefreshStatus();
    });
    return offDevices;
  }, [loadDevices, onRefreshStatus]);

  useEffect(() => {
    setNow(Date.now());
    const ticker = window.setInterval(() => setNow(Date.now()), 1000);
    const poller = window.setInterval(() => {
      void (async () => {
        try {
          if (!invite) {
            // A LAN click request creates its invitation without opening the
            // QR card. Still poll pending SAS so the local user can compare
            // the code before the candidate confirms.
            setPending(await desktop.pendingPairings());
            return;
          }
          const [nextDevices, nextPending] = await Promise.all([desktop.getDevices(), desktop.pendingPairings()]);
          setDevices(nextDevices);
          if (nextDevices.length > baselineCount.current) {
            pendingSeen.current = false;
            emptyPendingPolls.current = 0;
            setInvite(null);
            setInviteScope(null);
            setLocalQrOpen(false);
            setPending([]);
            onToast(
              t('pages-devices-page:the-new-device-has-joined-and-is-now-paired-you-can-send-it-clip'),
              'success',
            );
            await onRefreshStatus();
          } else if (pendingSeen.current && nextPending.length === 0) {
            emptyPendingPolls.current += 1;
            if (emptyPendingPolls.current >= 2) {
              // The phone declined the SAS dialog, disconnected, or the
              // invitation expired. Require two empty polls so the brief
              // PairConfirm -> MemberAdmit transition cannot look like a cancel.
              pendingSeen.current = false;
              emptyPendingPolls.current = 0;
              setInvite(null);
              setInviteScope(null);
              setLocalQrOpen(false);
              setPending([]);
              onToast(
                t('pages-devices-page:the-new-device-declined-to-join-so-this-pairing-code-is-no-longe'),
                'danger',
              );
            } else {
              setPending(nextPending);
            }
          } else {
            pendingSeen.current = nextPending.length > 0;
            emptyPendingPolls.current = 0;
            setPending(nextPending);
          }
        } catch {
          // Keep the invitation visible; transient polling errors are not fatal.
        }
      })();
    }, 1500);
    return () => {
      window.clearInterval(ticker);
      window.clearInterval(poller);
    };
  }, [invite, onRefreshStatus, onToast, t]);

  useEffect(() => {
    setAcknowledgedSas((current) => {
      if (current.length === 0) return current;
      const live = current.filter((key) => pending.some((item) => pairingSasKey(item) === key));
      return live.length === current.length ? current : live;
    });
  }, [pending]);

  useEffect(() => {
    if (localQrOpen && pending.length > 0) setLocalQrOpen(false);
  }, [localQrOpen, pending.length]);

  async function handleJoin() {
    const candidate = uri.trim();
    if (!candidate || joining) return;
    setJoining(true);
    setJoinSas(null);
    setJoinInviterName(null);
    setJoinViaInvitation(false);
    try {
      await desktop.joinHub(candidate);
      setUri('');
      onToast(t('pages-devices-page:joined-the-server-device-network-starting-sync'), 'success');
      await onRefreshStatus();
      await loadDevices();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setJoining(false);
      setJoinSas(null);
      setJoinInviterName(null);
      setJoinConfirmBusy(false);
    }
  }

  async function handlePairLAN(lan: DesktopStatus['lan_devices'][number]) {
    if (pairingLAN) return;
    setPairingLAN(lan.device_id);
    setJoinViaInvitation(true);
    try {
      await desktop.pairLanDiscovered(lan.device_id);
      await onRefreshStatus();
      onToast(t('pages-devices-page:lan-pairing-started-verify-the-6-digit-code-in-the-prompt'), 'success');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setPairingLAN(null);
      setJoinViaInvitation(false);
    }
  }

  async function answerJoinSas(accept: boolean) {
    if (joinConfirmBusy) return;
    setJoinConfirmBusy(true);
    setJoinSas(null);
    try {
      await desktop.answerPairingConfirmation(accept);
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setJoinConfirmBusy(false);
    }
  }

  async function handleInvite() {
    if (inviteBusy) return;
    setInviteBusy(true);
    try {
      const next = await desktop.createPairingInvitation();
      adoptInvitation(next, 'server');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleLocalInvite() {
    if (localInviteBusy) return;
    setLocalInviteBusy(true);
    try {
      const next = await desktop.createLocalPairingInvitation();
      adoptInvitation(next, 'local');
    } catch (caught) {
      onToast(errorText(caught), 'danger');
      setLocalQrOpen(false);
    } finally {
      setLocalInviteBusy(false);
    }
  }

  async function openLocalQr() {
    setLocalQrOpen(true);
    setNow(Date.now());
    if (invite && inviteScope === 'local' && invite.expires_at_ms > Date.now()) return;
    await handleLocalInvite();
  }

  function adoptInvitation(next: DesktopInvitation, scope: 'server' | 'local') {
    baselineCount.current = devices.length;
    pendingSeen.current = false;
    emptyPendingPolls.current = 0;
    setAcknowledgedSas([]);
    setPending([]);
    setInvite(next);
    setInviteScope(scope);
    setNow(Date.now());
  }

  async function copyInvite() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.uri);
      onToast(t('pages-devices-page:pairing-code-copied-open-nectos-pairing-screen-on-the-other-devi'), 'success');
    } catch {
      onToast(t('pages-devices-page:couldnt-access-the-clipboard-try-again-or-generate-a-new-pairing'), 'info');
    }
  }

  async function confirmSecurityAction() {
    if (!securityAction || securityBusy) return;
    setSecurityBusy(true);
    try {
      if (securityAction.kind === 'rotate') {
        const epoch = await desktop.rotateKey();
        onToast(
          t('pages-devices-page:the-security-key-was-updated-to-version-and-sent-to-all-devices', { 0: epoch }),
          'success',
        );
      } else if (securityAction.kind === 'leaveShared') {
        const epoch = await desktop.leaveSharedGroup();
        onToast(
          t('pages-devices-page:left-the-server-device-network-security-key-updated-to-version', { 0: epoch }),
          'success',
        );
      } else if (securityAction.kind === 'unpairLocal') {
        const device = securityAction.device;
        await desktop.unpairLocalDevice(device.device_id);
        onToast(
          t('pages-devices-page:ended-lan-pairing-with', { 0: device.name || t('common:unnamed-device') }),
          'success',
        );
      } else {
        const name = securityAction.device.name || t('common:unnamed-device');
        const legacyMock =
          securityAction.device.via_server === undefined && securityAction.device.via_lan === undefined;
        const epoch = legacyMock
          ? await desktop.revokeDevice(securityAction.device.device_id)
          : await desktop.removeServerAccess(securityAction.device.device_id);
        onToast(
          legacyMock
            ? t('pages-devices-page:removed-security-key-updated-to-version', { 0: name, 1: epoch })
            : t('pages-devices-page:removed-server-access-for-security-key-updated-to-version', { 0: name, 1: epoch }),
          'success',
        );
      }
      setSecurityAction(null);
    } catch (caught) {
      onToast(errorText(caught), 'danger');
      setSecurityAction(null);
    } finally {
      setSecurityBusy(false);
      await loadDevices();
      await onRefreshStatus();
    }
  }

  async function togglePermission(device: DesktopDevice, type: number, direction: 'send' | 'recv') {
    const key = `${device.device_id}:${type}:${direction}`;
    if (permissionBusyKey) return;
    const bit = 1 << type;
    const sendMask = device.send_mask ?? CONTENT_MASK_ALL;
    const recvMask = device.receive_mask ?? CONTENT_MASK_ALL;
    const nextSend = direction === 'send' ? sendMask ^ bit : sendMask;
    const nextRecv = direction === 'recv' ? recvMask ^ bit : recvMask;
    setPermissionBusyKey(key);
    try {
      await desktop.setPeerPermissions(device.device_id, nextSend, nextRecv);
      await loadDevices();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setPermissionBusyKey('');
    }
  }

  async function toggleDirection(device: DesktopDevice, direction: 'send' | 'recv') {
    const key = `${device.device_id}:direction:${direction}`;
    if (permissionBusyKey) return;
    const sendMask = device.send_mask ?? CONTENT_MASK_ALL;
    const recvMask = device.receive_mask ?? CONTENT_MASK_ALL;
    const nextSend = direction === 'send' ? (sendMask === 0 ? CONTENT_MASK_ALL : 0) : sendMask;
    const nextRecv = direction === 'recv' ? (recvMask === 0 ? CONTENT_MASK_ALL : 0) : recvMask;
    setPermissionBusyKey(key);
    try {
      // A master toggle is an all-or-nothing category change.
      await desktop.setPeerPermissions(device.device_id, nextSend, nextRecv);
      await loadDevices();
    } catch (caught) {
      onToast(errorText(caught), 'danger');
    } finally {
      setPermissionBusyKey('');
    }
  }

  const remaining = invite ? Math.max(0, invite.expires_at_ms - now) : 0;
  const remainingMinutes = Math.floor(remaining / 60000);
  const remainingSeconds = Math.floor((remaining % 60000) / 1000);
  const local = devices.find((device) => device.local);
  const serverPeerCount = devices.filter((device) => !device.local && deviceHasServerAccess(device)).length;
  const localOnly = Boolean(status.local_only);
  const serverOnline =
    status.server_access_state !== undefined ? status.server_access_state === 'online' : status.online;
  const hasSharedGroup = status.server_access_state
    ? ['online', 'offline', 'connecting', 'paused'].includes(status.server_access_state)
    : status.paired && !localOnly;
  const serverStateLabel = serverOnline
    ? t('common:connected')
    : status.server_access_state === 'paused'
      ? t('common:paused')
      : status.server_access_state === 'offline'
        ? t('pages-devices-page:temporarily-unavailable')
        : status.server_access_state === 'revoked'
          ? t('pages-devices-page:removed')
          : hasSharedGroup
            ? t('pages-devices-page:connecting')
            : t('common:not-connected');
  const lanDevices = status.lan_devices ?? [];
  const activeSas = pending.find((item) => !acknowledgedSas.includes(pairingSasKey(item))) ?? null;
  const remoteDevices = devices.filter((device) => !device.local);
  const permissionDevice = permissionDeviceID
    ? (devices.find((device) => device.device_id === permissionDeviceID) ?? null)
    : null;

  function acknowledgeSas() {
    if (!activeSas) return;
    setAcknowledgedSas((keys) =>
      keys.includes(pairingSasKey(activeSas)) ? keys : [...keys, pairingSasKey(activeSas)],
    );
  }

  function reviewSas() {
    const first = pending[0];
    if (!first) return;
    setAcknowledgedSas((keys) => keys.filter((key) => key !== pairingSasKey(first)));
  }

  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = activeTab === 'devices' ? 'network' : 'devices';
    setActiveTab(next);
    requestAnimationFrame(() => {
      document.getElementById(`devices-tab-${next}`)?.focus();
    });
  }

  const tabClass = (active: boolean) =>
    cn(
      'inline-flex h-9 items-center gap-2 rounded-full px-4 text-body font-medium transition-colors',
      active
        ? 'bg-vermilion-soft text-vermilion-dark shadow-[inset_0_0_0_1px_var(--n-vermilion)]'
        : 'text-muted hover:bg-paper hover:text-ink',
    );

  return (
    <div className="animate-fade-up">
      <PageHeader
        title={t('common:devices-connections')}
        description={t('pages-devices-page:this-devices-identity-lan-pairing-server-remote-access-and-conne')}
      />

      <LocalDeviceCard
        status={status}
        localDevice={local}
        remoteCount={remoteDevices.length}
        qrBusy={localInviteBusy}
        onOpenQr={() => void openLocalQr()}
      />

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t('pages-devices-page:tabs.switch-sections')}
          className="inline-flex items-center gap-1 rounded-full border border-line bg-paper-raised p-1 shadow-card"
        >
          <button
            type="button"
            role="tab"
            id="devices-tab-devices"
            aria-selected={activeTab === 'devices'}
            aria-controls="devices-panel-devices"
            tabIndex={activeTab === 'devices' ? 0 : -1}
            onClick={() => setActiveTab('devices')}
            onKeyDown={onTabKeyDown}
            className={tabClass(activeTab === 'devices')}
          >
            <Icon name="devices" size={14} />
            {t('pages-devices-page:tabs.devices')}
            <span className="rounded-full bg-paper-raised/80 px-1.5 py-0.5 text-caption font-semibold tabular-nums">
              {remoteDevices.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            id="devices-tab-network"
            aria-selected={activeTab === 'network'}
            aria-controls="devices-panel-network"
            tabIndex={activeTab === 'network' ? 0 : -1}
            onClick={() => setActiveTab('network')}
            onKeyDown={onTabKeyDown}
            className={tabClass(activeTab === 'network')}
          >
            <span aria-hidden="true" className={cn('size-1.5 rounded-full', serverOnline ? 'bg-moss' : 'bg-faint')} />
            <Icon name="globe" size={14} />
            {t('pages-devices-page:tabs.network')}
          </button>
        </div>
      </div>

      <div
        role="tabpanel"
        id="devices-panel-devices"
        aria-labelledby="devices-tab-devices"
        hidden={activeTab !== 'devices'}
      >
        <PeerList
          devices={devices}
          loading={loading}
          lanDevices={lanDevices}
          hideOffline={hideOffline}
          onHideOfflineChange={setHideOffline}
          lanProbing={lanProbing}
          onProbeLan={(device) => void probeLan(device)}
          lanScanning={lanScanning}
          onRescanLan={() => void rescanLan()}
          onEditPermissions={(target) =>
            setPermissionDeviceID((current) => (current === target.device_id ? null : target.device_id))
          }
          onAskRevoke={(target) => setSecurityAction({ kind: 'revoke', device: target })}
          onUnpairLocal={(target) => setSecurityAction({ kind: 'unpairLocal', device: target })}
          pairingLAN={pairingLAN}
          onPairLan={(lan) => void handlePairLAN(lan)}
          permissionDevice={permissionDevice}
          permissionBusyKey={permissionBusyKey}
          onTogglePermission={(device, type, direction) => void togglePermission(device, type, direction)}
          onToggleDirection={(device, direction) => void toggleDirection(device, direction)}
          onClosePermissions={() => setPermissionDeviceID(null)}
        />
      </div>
      <div
        role="tabpanel"
        id="devices-panel-network"
        aria-labelledby="devices-tab-network"
        hidden={activeTab !== 'network'}
      >
        <div className="mt-5 max-w-[760px]">
          <ServerPanel
            status={status}
            serverOnline={serverOnline}
            hasSharedGroup={hasSharedGroup}
            serverStateLabel={serverStateLabel}
            serverPeerCount={serverPeerCount}
            uri={uri}
            onUriChange={setUri}
            joining={joining}
            onJoin={() => void handleJoin()}
            invite={invite}
            inviteScope={inviteScope}
            inviteBusy={inviteBusy}
            onInvite={() => void handleInvite()}
            onCopyInvite={() => void copyInvite()}
            remaining={remaining}
            remainingMinutes={remainingMinutes}
            remainingSeconds={remainingSeconds}
            pending={pending}
            activeSas={activeSas}
            onReviewSas={reviewSas}
            securityBusy={securityBusy}
            onRotate={() => setSecurityAction({ kind: 'rotate' })}
            onLeaveShared={() => setSecurityAction({ kind: 'leaveShared' })}
          />
        </div>
      </div>

      <PairDialogs
        localQrOpen={localQrOpen}
        invite={invite}
        inviteScope={inviteScope}
        localInviteBusy={localInviteBusy}
        remaining={remaining}
        remainingMinutes={remainingMinutes}
        remainingSeconds={remainingSeconds}
        activeSas={activeSas}
        securityAction={securityAction}
        onCloseLocalQr={() => setLocalQrOpen(false)}
        onLocalInvite={() => void handleLocalInvite()}
        joinSas={joinSas}
        joinInviterName={joinInviterName}
        joinViaInvitation={joinViaInvitation}
        joinConfirmBusy={joinConfirmBusy}
        onAnswerJoinSas={(accept) => void answerJoinSas(accept)}
        pairRequests={pairRequests}
        pairRequestBusy={pairRequestBusy}
        onAnswerPairRequest={(accept) => void answerPairRequest(accept)}
        onAcknowledgeSas={acknowledgeSas}
        securityBusy={securityBusy}
        epoch={status.epoch}
        onConfirmSecurity={() => void confirmSecurityAction()}
        onCancelSecurity={() => setSecurityAction(null)}
      />
    </div>
  );
}
