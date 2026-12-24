import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { formatDateTime, formatRelativeTime, shortDeviceId } from "../lib/format";
import { cn } from "../lib/cn";
import type {
  DesktopDevice,
  DesktopInvitation,
  DesktopPairRequest,
  DesktopPairingPending,
  DesktopStatus,
  ToastTone,
} from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MessageDialog } from "../components/MessageDialog";
import { JoinSasDialog } from "../components/JoinSasDialog";
import { LanCandidatesNotice } from "../components/LanCandidatesNotice";
import { CONTENT_MASK_ALL, CONTENT_TYPES, contentLabels, maskAllows } from "../lib/content";

interface DevicesPageProps {
  status: DesktopStatus;
  onRefreshStatus: () => void | Promise<void>;
  onToast: (message: string, tone?: ToastTone) => void;
}

type PendingSecurityAction =
  | { kind: "rotate" }
  | { kind: "revoke"; device: DesktopDevice };

const platformNames: Record<number, string> = {
  0: "Windows",
  1: "macOS",
  2: "Linux",
  3: "Android",
  4: "服务器",
  5: "浏览器",
};

function pairingSasKey(item: DesktopPairingPending): string {
  return `${item.device_id}:${item.sas}`;
}

function devicePlatform(platform: number): string {
  return platformNames[platform] ?? "未知设备";
}

function deviceIcon(device: DesktopDevice): IconName {
  if (device.local) return "monitor";
  switch (device.platform) {
    case 0:
    case 1:
    case 2:
      return "monitor";
    case 4:
      return "database";
    default:
      return "devices";
  }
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
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-line/70 bg-paper/65 px-4 py-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-pine-700">
        <Icon name={deviceIcon(device)} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-[13px] font-semibold text-ink-soft">{device.name || "未命名设备"}</p>
          {device.local && (
            <span className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-[9.5px] font-medium text-muted">本机</span>
          )}
          {!device.local && device.via_server && (
            <span className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-[9.5px] font-medium text-muted">通过服务器</span>
          )}
          {!device.local && device.via_lan && (
            <span className="rounded-full border border-line bg-paper-raised px-2 py-0.5 text-[9.5px] font-medium text-muted">局域网直连</span>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-faint">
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
                title={`局域网地址 ${device.lan_address}${device.lan_last_success_ms ? ` · 上次成功 ${formatDateTime(device.lan_last_success_ms)}` : ""} · 点击测试局域网直连`}
                aria-label={`测试局域网直连 ${device.name || "未命名设备"}`}
                onClick={() => onProbeLan(device)}
              >
                {lanProbing ? "正在检测…" : "局域网直连 · 测试"}
              </button>
            </>
          )}
          {!device.local && !device.online && device.last_seen_ms > 0 && (
            <>
              <span>·</span>
              <span>最后在线：{formatRelativeTime(device.last_seen_ms)}</span>
            </>
          )}
          {!device.local && !device.online && device.lan_discovered && (
            <>
              <span>·</span>
              <span>局域网发现（未连接）</span>
            </>
          )}
          {!device.local && device.online && (
            <>
              <span>·</span>
              <span>
                {device.server_online && device.direct_online
                  ? "服务器与局域网均已连接"
                  : device.direct_online
                    ? "已通过局域网连接"
                    : device.server_online
                      ? "已通过服务器连接"
                      : "已在局域网发现"}
              </span>
            </>
          )}
        </p>
      </div>
      <span
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold",
          device.online ? "bg-moss-soft text-moss" : "bg-paper-deep text-muted",
        )}
      >
        <span className={cn("size-1.5 rounded-full", device.online ? "bg-moss" : "bg-faint")} />
        {device.online ? "在线" : "离线"}
      </span>
      {!device.local && (
        <>
          <button
            type="button"
            className="shrink-0 rounded-lg border border-line px-2 py-1 text-[10.5px] font-medium text-ink-soft transition hover:bg-paper-deep"
            onClick={() => onEditPermissions(device)}
            aria-label={`管理内容权限 ${device.name || "未命名设备"}`}
          >
            权限
          </button>
          {device.via_lan && (
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-medium text-danger transition hover:bg-danger-soft"
              onClick={() => onUnpairLocal(device)}
              aria-label={`解除局域网直连 ${device.name || "未命名设备"}`}
            >
              解除直连
            </button>
          )}
          {(device.via_server || device.via_server === undefined) && (
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-medium text-danger transition hover:bg-danger-soft"
              onClick={() => onAskRevoke(device)}
              aria-label={`移除设备 ${device.name || "未命名设备"}`}
            >
              移除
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
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "rounded-full px-2.5 py-1 text-[10.5px] font-semibold transition disabled:opacity-50",
        checked ? "bg-moss-soft text-moss" : "bg-paper-deep text-muted",
      )}
    >
      {checked ? "允许" : "关闭"}
    </button>
  );
}

function ContentPermissionPanel({
  device,
  busyKey,
  onToggle,
  onClose,
}: {
  device: DesktopDevice;
  busyKey: string;
  onToggle: (device: DesktopDevice, type: number, direction: "send" | "recv") => void;
  onClose: () => void;
}) {
  const sendMask = device.send_mask ?? CONTENT_MASK_ALL;
  const recvMask = device.receive_mask ?? CONTENT_MASK_ALL;
  const remoteRecv = device.remote_recv_mask ?? CONTENT_MASK_ALL;
  const remoteSend = device.remote_send_mask ?? CONTENT_MASK_ALL;
  return (
    <section className={cn(panel, "mt-4 p-5")} aria-labelledby="content-permissions-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={eyebrow}>CONTENT PERMISSIONS · 内容权限</p>
          <h3 id="content-permissions-title" className="mt-1 font-display text-[20px] font-semibold text-ink">
            {device.name || "未命名设备"}
          </h3>
          <p className="mt-1.5 max-w-[700px] text-[11px] leading-relaxed text-muted">
            发送需要两边都允许；关闭接收后，对方不会上传这类内容，未及时同步时也会在下载前被拒绝。
          </p>
        </div>
        <button type="button" className="rounded-lg px-2.5 py-1 text-[11px] text-muted hover:bg-paper-deep" onClick={onClose}>
          收起
        </button>
      </div>
      <div className="mt-4 overflow-hidden rounded-xl border border-line/70">
        <div className="grid grid-cols-[1fr_7rem_7rem] gap-2 bg-paper-deep px-3 py-2 text-[10px] font-semibold text-muted">
          <span>内容类别</span>
          <span>向它发送</span>
          <span>允许它发来</span>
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
                <p className="text-[12px] font-medium text-ink-soft">{item.label}</p>
                {send && !remoteAllowsSend && (
                  <p className="mt-0.5 text-[10px] text-danger">对方当前未允许接收{item.label}</p>
                )}
              </div>
              <PermissionSwitch
                label={`允许向该设备发送${item.label}`}
                checked={send}
                disabled={busyKey === `${device.device_id}:${index}:send`}
                onClick={() => onToggle(device, index, "send")}
              />
              <PermissionSwitch
                label={`允许该设备发来${item.label}`}
                checked={recv}
                disabled={busyKey === `${device.device_id}:${index}:recv`}
                onClick={() => onToggle(device, index, "recv")}
              />
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
        对方最近声明的接收范围：{contentLabels(remoteRecv) || "无"}；允许向本机发送的范围：
        {contentLabels(remoteSend) || "无"}。已经送达的内容不会因关闭权限而撤回。
      </p>
    </section>
  );
}

export function DevicesPage({ status, onRefreshStatus, onToast }: DevicesPageProps) {
  const [devices, setDevices] = useState<DesktopDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [uri, setUri] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinSas, setJoinSas] = useState<string | null>(null);
  const [joinInviterName, setJoinInviterName] = useState<string | null>(null);
  const [joinViaInvitation, setJoinViaInvitation] = useState(false);
  const [joinConfirmBusy, setJoinConfirmBusy] = useState(false);
  const [invite, setInvite] = useState<DesktopInvitation | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [creatingLocal, setCreatingLocal] = useState(false);
  const [pairingLAN, setPairingLAN] = useState<string | null>(null);
  const [invitingLAN, setInvitingLAN] = useState<string | null>(null);
  const [serverURL, setServerURL] = useState("");
  const [bindToken, setBindToken] = useState("");
  const [bindingServer, setBindingServer] = useState(false);
  const [serverBindError, setServerBindError] = useState("");
  const [pending, setPending] = useState<DesktopPairingPending[]>([]);
  const [pairRequests, setPairRequests] = useState<DesktopPairRequest[]>([]);
  const [pairRequestBusy, setPairRequestBusy] = useState(false);
  const [acknowledgedSas, setAcknowledgedSas] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [securityAction, setSecurityAction] = useState<PendingSecurityAction | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [lanProbing, setLanProbing] = useState<string | null>(null);
  const [hideOffline, setHideOffline] = useState(() => {
    try {
      return window.localStorage.getItem("necto.hideOffline") === "1";
    } catch {
      return false;
    }
  });
  const [permissionDeviceID, setPermissionDeviceID] = useState<string | null>(null);
  const [permissionBusyKey, setPermissionBusyKey] = useState("");
  const baselineCount = useRef(0);
  const pendingSeen = useRef(false);
  const emptyPendingPolls = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem("necto.hideOffline", hideOffline ? "1" : "0");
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
      onToast(errorText(caught), "danger");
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
        accept ? `已允许 ${request.name || shortDeviceId(request.device_id)} 的配对请求。` : "已拒绝配对请求。",
        accept ? "success" : "info",
      );
    } catch (caught) {
      onToast(errorText(caught), "danger");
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

  const probeLan = useCallback(async (device: DesktopDevice) => {
    if (!device.lan_address) return;
    setLanProbing(device.device_id);
    try {
      const reachable = await desktop.probeLanPeer(device.device_id);
      onToast(
        reachable
          ? `局域网直连成功：${device.name || "未命名设备"}`
          : `局域网直连未通过：${device.name || "未命名设备"}`,
        reachable ? "success" : "danger",
      );
    } catch (caught) {
      onToast(`局域网直连失败：${errorText(caught)}`, "danger");
    } finally {
      setLanProbing(null);
    }
  }, [onToast]);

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
          const [nextDevices, nextPending] = await Promise.all([
            desktop.getDevices(),
            desktop.pendingPairings(),
          ]);
          setDevices(nextDevices);
          if (nextDevices.length > baselineCount.current) {
            pendingSeen.current = false;
            emptyPendingPolls.current = 0;
            setInvite(null);
            setPending([]);
            onToast("新设备已加入并完成配对，现在可以给它发送剪贴板和文件。", "success");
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
              setPending([]);
              onToast("新设备拒绝加入，这个配对码已失效。请重新生成配对码。", "danger");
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
  }, [invite, onRefreshStatus, onToast]);

  useEffect(() => {
    setAcknowledgedSas((current) => {
      if (current.length === 0) return current;
      const live = current.filter((key) => pending.some((item) => pairingSasKey(item) === key));
      return live.length === current.length ? current : live;
    });
  }, [pending]);

  async function handleJoin() {
    const candidate = uri.trim();
    if (!candidate || joining) return;
    setJoining(true);
    setJoinSas(null);
    setJoinInviterName(null);
    setJoinViaInvitation(false);
    try {
      await desktop.joinHub(candidate);
      setUri("");
      onToast("配对成功。正在开始同步。", "success");
      await onRefreshStatus();
      await loadDevices();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setJoining(false);
      setJoinSas(null);
      setJoinInviterName(null);
      setJoinConfirmBusy(false);
    }
  }

  async function handleCreateLocalGroup() {
    if (creatingLocal) return;
    setCreatingLocal(true);
    try {
      await desktop.createLocalGroup();
      await onRefreshStatus();
      onToast("已创建仅局域网设备网络。请生成配对码，让同一局域网内的另一台设备加入。", "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setCreatingLocal(false);
    }
  }

  async function handlePairLAN(lan: DesktopStatus["lan_devices"][number]) {
    if (pairingLAN) return;
    setPairingLAN(lan.device_id);
    setJoinViaInvitation(true);
    try {
      await desktop.pairLanDiscovered(lan.device_id);
      await onRefreshStatus();
      onToast("已通过局域网发起配对。请在提示中核对 6 位验证码。", "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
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
      onToast(errorText(caught), "danger");
    } finally {
      setJoinConfirmBusy(false);
    }
  }

  async function handleInvite() {
    if (inviteBusy) return;
    setInviteBusy(true);
    try {
      const next = await desktop.createPairingInvitation();
      adoptInvitation(next);
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setInviteBusy(false);
    }
  }

  function adoptInvitation(next: DesktopInvitation) {
      baselineCount.current = devices.length;
      pendingSeen.current = false;
      emptyPendingPolls.current = 0;
      setAcknowledgedSas([]);
      setPending([]);
      setInvite(next);
      setNow(Date.now());
  }

  async function handleInviteLAN(lan: DesktopStatus["lan_devices"][number]) {
    if (invitingLAN) return;
    setInvitingLAN(lan.device_id);
    try {
      const next = await desktop.inviteLanDiscovered(lan.device_id);
      adoptInvitation(next);
      onToast("已向局域网设备发出配对邀请；对方确认后，请在这里核对 6 位验证码。", "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setInvitingLAN(null);
    }
  }

  async function bindServer() {
    if (bindingServer || !serverURL.trim()) return;
    setBindingServer(true);
    setServerBindError("");
    try {
      await desktop.connectLocalGroupToServer(serverURL.trim(), bindToken.trim());
      setBindToken("");
      await onRefreshStatus();
      await loadDevices();
      onToast(
        bindToken.trim()
          ? "已把局域网设备网络绑定到服务器，其他成员可用同一个服务器地址接入。"
          : "已连接到当前服务器设备网络。",
        "success",
      );
    } catch (caught) {
      setServerBindError(errorText(caught));
    } finally {
      setBindingServer(false);
    }
  }

  async function copyInvite() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.uri);
      onToast("配对码已复制。请在另一台设备上打开 Necto 的配对入口并粘贴。", "success");
    } catch {
      onToast("无法访问剪贴板。请重试，或重新生成配对码。", "info");
    }
  }

  async function unpairLocal(device: DesktopDevice) {
    try {
      await desktop.unpairLocalDevice(device.device_id);
      onToast(`已解除与 ${device.name || "未命名设备"} 的局域网直连。`, "success");
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      await loadDevices();
      await onRefreshStatus();
    }
  }

  async function confirmSecurityAction() {
    if (!securityAction || securityBusy) return;
    setSecurityBusy(true);
    try {
      if (securityAction.kind === "rotate") {
        const epoch = await desktop.rotateKey();
        onToast(`安全密钥已更新为第 ${epoch} 版，并已发送给所有设备。`, "success");
      } else {
        const name = securityAction.device.name || "未命名设备";
        const epoch = await desktop.revokeDevice(securityAction.device.device_id);
        onToast(`已移除 ${name}。安全密钥已更新为第 ${epoch} 版。`, "success");
      }
      setSecurityAction(null);
    } catch (caught) {
      onToast(errorText(caught), "danger");
      setSecurityAction(null);
    } finally {
      setSecurityBusy(false);
      await loadDevices();
      await onRefreshStatus();
    }
  }

  async function togglePermission(device: DesktopDevice, type: number, direction: "send" | "recv") {
    const key = `${device.device_id}:${type}:${direction}`;
    if (permissionBusyKey) return;
    const bit = 1 << type;
    const sendMask = device.send_mask ?? CONTENT_MASK_ALL;
    const recvMask = device.receive_mask ?? CONTENT_MASK_ALL;
    const nextSend = direction === "send" ? sendMask ^ bit : sendMask;
    const nextRecv = direction === "recv" ? recvMask ^ bit : recvMask;
    setPermissionBusyKey(key);
    try {
      await desktop.setPeerPermissions(device.device_id, nextSend, nextRecv);
      await loadDevices();
    } catch (caught) {
      onToast(errorText(caught), "danger");
    } finally {
      setPermissionBusyKey("");
    }
  }

  const remaining = invite ? Math.max(0, invite.expires_at_ms - now) : 0;
  const remainingMinutes = Math.floor(remaining / 60000);
  const remainingSeconds = Math.floor((remaining % 60000) / 1000);
  const local = devices.find((device) => device.local);
  const onlinePeers = devices.filter((device) => !device.local && device.online).length;
  const lanDevices = status.lan_devices ?? [];
  const activeSas = pending.find((item) => !acknowledgedSas.includes(pairingSasKey(item))) ?? null;
  const visibleDevices = hideOffline
    ? devices.filter((device) => device.local || device.online)
    : devices;
  const permissionDevice = permissionDeviceID
    ? devices.find((device) => device.device_id === permissionDeviceID) ?? null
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

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="DEVICES · 设备"
        title={
          status.paired ? (
            "设备与配对"
          ) : (
            "连接新设备"
          )
        }
        description={
          status.paired
            ? "在这里管理已配对的设备、连接状态和配对码；发送内容请前往“主动发送”，查看记录请前往“历史”。"
            : "从已配对的设备获取配对码，粘贴到下方完成配对。"
        }
      />

      {status.local_only && (
        <section className={cn(panel, "mt-5 p-5")} aria-labelledby="bind-server-title">
          <p className={eyebrow}>SERVER · 服务器连接</p>
          <h2 id="bind-server-title" className="mt-1 font-display text-[20px] font-semibold text-ink">
            把局域网设备网络绑定到服务器
          </h2>
          <p className="mt-1.5 max-w-[760px] text-[11px] leading-relaxed text-muted">
            服务器管理员先运行 <code>necto pair bind-token</code> 生成一次性令牌。第一台设备填写服务器地址和令牌；
            服务器完成准入后，其余成员只需填写同一个服务器地址，不需要重复使用令牌。
          </p>
          <div className="mt-3 flex flex-col gap-2.5 md:flex-row">
            <label className="flex-1">
              <span className="mb-1 block text-[10.5px] font-semibold text-ink-soft">服务器地址</span>
              <input
                type="url"
                value={serverURL}
                onChange={(event) => setServerURL(event.target.value)}
                placeholder="http://192.168.1.10:8080"
                className={inputClass}
                disabled={bindingServer}
                autoComplete="off"
              />
            </label>
            <label className="flex-1">
              <span className="mb-1 block text-[10.5px] font-semibold text-ink-soft">一次性绑定令牌（主设备填写）</span>
              <input
                type="password"
                value={bindToken}
                onChange={(event) => setBindToken(event.target.value)}
                placeholder="其他成员可留空，直接填服务器地址"
                className={inputClass}
                disabled={bindingServer}
                autoComplete="off"
              />
            </label>
          </div>
          {serverBindError && (
            <div className="mt-3 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-[11px] text-danger" role="alert">
              {serverBindError}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={buttonPrimary}
              disabled={bindingServer || !serverURL.trim()}
              onClick={() => void bindServer()}
            >
              {bindingServer ? "正在绑定…" : "绑定到服务器"}
            </button>
            <span className="text-[10.5px] text-muted">绑定不会上传已经送达的本地历史；它只让服务器开始为这个组转发之后的内容。</span>
          </div>
        </section>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
        <section className={cn(panel, "relative overflow-hidden p-6")}>
          <div className="absolute -right-10 -top-12 size-48 rounded-full bg-pine-100/70 blur-2xl" />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <p className={eyebrow}>THIS DEVICE · 当前设备</p>
              <h2 className="mt-1.5 font-display text-[27px] font-semibold tracking-[-0.03em] text-ink">
                {status.device_name || "这台设备"}
              </h2>
            </div>
            <span className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10.5px] font-semibold",
              status.online ? "bg-moss-soft text-moss" : "bg-paper-deep text-muted",
            )}>
              <span className={cn("size-1.5 rounded-full", status.online ? "bg-moss" : "bg-faint")} />
              {status.online ? "已连接" : status.paired ? "离线" : "未配对"}
            </span>
          </div>

          <div className="relative mt-6 flex items-center gap-4 rounded-2xl border border-line/70 bg-paper/75 p-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-pine-900 text-paper shadow-card">
              <Icon name="monitor" size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-ink-soft">{devicePlatform(local?.platform ?? 0)} · 桌面端</p>
              <p className="mt-1 break-all font-mono text-[10.5px] text-faint" title={status.device_id}>
                设备 ID {shortDeviceId(status.device_id)}
              </p>
            </div>
          </div>

          <dl className="relative mt-5 grid grid-cols-2 gap-x-5 gap-y-4 text-[12px]">
            <div>
              <dt className="text-[10.5px] text-faint">配对状态</dt>
              <dd className="mt-1 inline-flex items-center gap-1.5 font-medium text-ink-soft">
                <Icon name="shield" size={13} className={status.paired ? "text-moss" : "text-gold"} />
                {status.paired ? "已配对" : "未配对"}
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">在线设备</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.online ? `${onlinePeers + 1} 台` : "仅本机"}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">密钥版本</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.paired ? `第 ${status.epoch} 版` : "—"}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">本机历史</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.history_count} 条</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">最近收录</dt>
              <dd className="mt-1 font-medium text-ink-soft">
                {status.last_capture_ms ? formatDateTime(status.last_capture_ms) : "尚未收录"}
              </dd>
            </div>
          </dl>
        </section>

        <section className={cn(panel, "p-6")}>
          <p className={eyebrow}>LINK · 连接</p>
          <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
            {status.paired ? status.online ? "已连接到服务器" : "正在连接服务器…" : "从其他设备加入"}
          </h2>
          <dl className="mt-5 space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">服务器地址</dt>
              <dd className="max-w-[240px] truncate font-mono text-[11px] text-ink-soft" title={status.hub_url || undefined}>
                {status.hub_url || (status.hub_enabled ? "未配置" : "已禁用")}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">连接方式</dt>
              <dd className={cn("inline-flex items-center gap-1.5 font-medium", status.online ? "text-moss" : "text-faint")}>
                <span className={cn("size-1.5 rounded-full", status.online ? "bg-moss" : "bg-faint")} />
                {status.online
                  ? "已加密同步"
                  : status.paired
                    ? "正在重连…"
                    : "未连接"}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">其他设备</dt>
              <dd className="font-medium text-ink-soft">{devices.filter((device) => !device.local).length} 台</dd>
            </div>
          </dl>
          {status.sync_note && <p className="mt-4 text-[11px] leading-relaxed text-faint">{status.sync_note}</p>}
        </section>
      </div>

      {!status.paired && (
        <section className={cn(panel, "mt-5 p-6")} aria-labelledby="pair-join-title">
          <p className={eyebrow}>PAIR · 加入设备网络</p>
          <h2 id="pair-join-title" className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
            粘贴可信设备给出的配对码
          </h2>
          <p className="mt-2 max-w-[720px] text-[12px] leading-relaxed text-muted">
            在已配对的手机或电脑上打开“设备”页，生成并复制配对码，粘贴到下方。同一 Wi-Fi 内即使服务器暂时离线也可以配对。配对码有效期 5 分钟，只能使用一次。
          </p>
          {!status.revoked && (
            <LanCandidatesNotice candidates={status.lan_candidates} className="mt-4" />
          )}
          {status.lan_devices.length > 0 && (
            <ul className="mt-3 grid gap-2 md:grid-cols-2" aria-label="可点击配对的局域网设备">
              {status.lan_devices.map((lan) => (
                <li
                  key={lan.device_id}
                  className="flex items-center gap-3 rounded-xl border border-line/70 bg-paper px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[10px] text-faint" title={lan.device_id}>
                      {shortDeviceId(lan.device_id)}
                    </p>
                    <p className="mt-0.5 break-all font-mono text-[10px] text-muted">{lan.address}</p>
                  </div>
                  <button
                    type="button"
                    className={buttonSecondary}
                    disabled={pairingLAN !== null}
                    onClick={() => void handlePairLAN(lan)}
                    aria-label={`通过局域网与设备 ${shortDeviceId(lan.device_id)} 配对`}
                  >
                    {pairingLAN === lan.device_id ? "正在配对…" : "配对"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-col gap-3">
            <label htmlFor="pair-uri" className="text-xs font-semibold text-ink-soft">配对码</label>
            <textarea
              id="pair-uri"
              value={uri}
              onChange={(event) => setUri(event.target.value)}
              placeholder="粘贴配对码"
              className={cn(inputClass, "min-h-[108px] resize-y font-mono text-[11px] leading-[1.7]")}
              disabled={joining}
              spellCheck={false}
              autoComplete="off"
            />
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className={buttonPrimary} onClick={() => void handleJoin()} disabled={joining || !uri.trim()}>
                <Icon name={joining ? "spinner" : "shield"} size={16} className={joining ? "animate-spin" : ""} />
                {joining ? "正在配对…" : "配对并连接"}
              </button>
              <span className="text-[11px] text-muted">配对成功后会自动开始同步，不需要重启。</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 border-t border-line/60 pt-4">
              <button
                type="button"
                className={buttonSecondary}
                disabled={creatingLocal}
                onClick={() => void handleCreateLocalGroup()}
              >
                {creatingLocal ? "正在创建…" : "创建仅局域网设备网络"}
              </button>
              <span className="text-[11px] text-muted">
                没有服务器或还没有设备网络时，可以先在本机创建。别的设备仍通过配对码加入；这个组不连接服务器。
              </span>
            </div>
          </div>
        </section>
      )}

      {status.paired && (
        <section className={cn(panel, "mt-5 overflow-hidden p-6")} aria-labelledby="pair-invite-title">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-[620px]">
              <p className={eyebrow}>PAIR · 配对新设备</p>
              <h2 id="pair-invite-title" className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
                让新设备加入设备网络
              </h2>
              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                生成后将配对码交给新设备。同一局域网内的设备即使服务器离线也能直接配对；新成员会在服务器恢复后自动登记。配对码仅在本机保留 5 分钟，不会保存到日志或磁盘。
              </p>
            </div>
            <button type="button" className={buttonSecondary} onClick={() => void handleInvite()} disabled={inviteBusy}>
              <Icon name={inviteBusy ? "spinner" : "spark"} size={15} className={inviteBusy ? "animate-spin" : ""} />
              {invite ? "重新生成" : "生成配对码"}
            </button>
          </div>

          {invite && (
            <div className="mt-5 rounded-2xl border border-line/80 bg-paper p-4">
              {remaining > 0 && invite.qr_data_url && (
                <div className="mb-4 flex justify-center">
                  <img
                    src={invite.qr_data_url}
                    alt="配对二维码"
                    className="size-[240px] rounded-2xl border border-line bg-white p-3"
                  />
                </div>
              )}
              <div className="mb-2 flex items-center justify-center gap-3">
                <span className={cn("text-[10.5px] font-medium", remaining > 0 ? "text-muted" : "text-danger")}>
                  {remaining > 0 ? `${remainingMinutes}:${remainingSeconds.toString().padStart(2, "0")} 后失效` : "已失效，请重新生成"}
                </span>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-muted" role="status">
                {pending.length > 0 ? (
                  <>
                    {pending.length === 1 ? (
                      <>
                        新设备 <span className="font-mono">{shortDeviceId(pending[0].device_id)}</span>{" "}
                        正在配对，请核对 6 位验证码。
                      </>
                    ) : (
                      `${pending.length} 台新设备正在配对，请逐台核对 6 位验证码。`
                    )}
                    {!activeSas && (
                      <button
                        type="button"
                        className="ml-1.5 font-medium text-vermilion underline decoration-dotted underline-offset-2 hover:text-vermilion-dark"
                        onClick={reviewSas}
                      >
                        查看验证码
                      </button>
                    )}
                  </>
                ) : (
                  "等待新设备使用配对码连接…"
                )}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" className={buttonPrimary} onClick={() => void copyInvite()} disabled={remaining <= 0}>
                  <Icon name="copy" size={15} /> 复制配对码
                </button>
                <span className="text-[11px] text-muted">在新设备上粘贴并确认。</span>
              </div>
            </div>
          )}
        </section>
      )}

      <section className={cn(panel, "mt-5 overflow-hidden")} aria-labelledby="lan-devices-title">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>LAN · 本地网络</p>
            <h2 id="lan-devices-title" className="mt-1 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
              当前 Wi-Fi 的 Necto 设备
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-[10.5px] text-muted">
            <Icon name="devices" size={12} />
            发现 {lanDevices.length} 台
          </span>
        </div>
        <div className="px-5 py-5">
          <p className="max-w-[760px] text-[11.5px] leading-relaxed text-muted">
            只列出当前 Wi-Fi 内能通过 mDNS 发现的 Necto 设备，与服务器在线状态无关。未配对设备仅显示设备 ID 和局域网地址。
          </p>
          {lanDevices.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-6 text-center">
              <p className="font-semibold text-ink-soft">没有发现局域网设备</p>
              <p className="mx-auto mt-1.5 max-w-[520px] text-[11px] leading-relaxed text-muted">
                请确认另一端已打开 Necto，并与这台电脑连接到同一个 Wi-Fi（路由器未开启 AP 隔离）。
              </p>
            </div>
          ) : (
            <ul className="mt-4 grid gap-2.5 md:grid-cols-2" aria-label="局域网设备列表">
              {lanDevices.map((lan) => {
                const paired = devices.find((device) => !device.local && device.device_id === lan.device_id);
                return (
                  <li
                    key={lan.device_id}
                    className="flex min-w-0 items-center gap-3 rounded-2xl border border-line/70 bg-paper/65 px-4 py-3.5"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-paper-deep text-pine-700">
                      <Icon name={paired ? deviceIcon(paired) : "devices"} size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[13px] font-semibold text-ink-soft">
                          {paired?.name || "未配对设备"}
                        </p>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[9.5px] font-medium",
                            paired
                              ? "border-moss/20 bg-moss-soft/60 text-moss"
                              : "border-line bg-paper-raised text-muted",
                          )}
                        >
                          {paired ? "已配对" : "未配对"}
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[10px] text-faint">
                        {paired ? `${devicePlatform(paired.platform)} · ` : ""}
                        {shortDeviceId(lan.device_id)}
                      </p>
                      <p className="mt-1 break-all font-mono text-[10px] text-muted">
                        {lan.address}
                      </p>
                    </div>
                    {!paired && status.paired && (
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-line px-2.5 py-1.5 text-[10.5px] font-medium text-ink-soft transition hover:bg-paper-deep disabled:opacity-50"
                        disabled={invitingLAN !== null}
                        onClick={() => void handleInviteLAN(lan)}
                        aria-label={`邀请局域网设备 ${shortDeviceId(lan.device_id)} 加入当前设备网络`}
                      >
                        {invitingLAN === lan.device_id ? "发送中…" : "邀请"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
            列表随当前 Wi-Fi 的局域网发现自动更新；地址只是发现提示，直连时仍会校验设备身份。
          </p>
        </div>
      </section>

      <section className={cn(panel, "mt-5 overflow-hidden")}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>PEERS · 设备列表</p>
            <h2 className="mt-1 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
              {devices.length > 0
                ? hideOffline
                  ? `显示 ${visibleDevices.length} / ${devices.length} 台设备`
                  : `${devices.length} 台设备`
                : loading ? "正在读取…" : "还没有设备"}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {status.paired && (
              <button
                type="button"
                className={buttonSecondary}
                disabled={!status.online || securityBusy}
                onClick={() => setSecurityAction({ kind: "rotate" })}
              >
                <Icon name="refresh" size={13} />
                更新密钥
              </button>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-[10.5px] text-muted">
              <Icon name="shield" size={12} />
              {status.paired ? "端到端加密" : "加入后可同步"}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-[10.5px] text-muted">
              <input
                type="checkbox"
                checked={hideOffline}
                onChange={(event) => setHideOffline(event.target.checked)}
              />
              隐藏离线设备
            </label>
          </div>
        </div>
        <div className="px-5 py-5">
          {devices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-paper-deep text-muted"><Icon name="devices" size={25} /></span>
              <p className="mt-4 font-display text-[20px] font-semibold text-ink">无法读取设备列表</p>
              <p className="mt-1.5 max-w-[360px] text-[11.5px] leading-relaxed text-muted">请重试；配对新设备后，这里会显示设备名称、平台和在线状态。</p>
            </div>
          ) : visibleDevices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
              <p className="font-display text-[20px] font-semibold text-ink">当前没有在线的其他设备</p>
              <p className="mt-1.5 text-[11.5px] text-muted">离线设备仍然保留，关闭过滤即可查看。</p>
              <button type="button" className={cn(buttonSecondary, "mt-4")} onClick={() => setHideOffline(false)}>
                显示离线设备
              </button>
            </div>
          ) : (
            <ul className="grid gap-2.5 md:grid-cols-2">
              {visibleDevices.map((device) => (
                <DeviceRow
                  key={device.device_id}
                  device={device}
                  lanProbing={lanProbing === device.device_id}
                  onProbeLan={probeLan}
                  onEditPermissions={(target) =>
                    setPermissionDeviceID((current) => current === target.device_id ? null : target.device_id)
                  }
                  onAskRevoke={(target) => setSecurityAction({ kind: "revoke", device: target })}
                  onUnpairLocal={(target) => void unpairLocal(target)}
                />
              ))}
            </ul>
          )}
          {permissionDevice && (
            <ContentPermissionPanel
              device={permissionDevice}
              busyKey={permissionBusyKey}
              onToggle={(device, type, direction) => void togglePermission(device, type, direction)}
              onClose={() => setPermissionDeviceID(null)}
            />
          )}
        </div>
      </section>

      <JoinSasDialog
        sas={joinSas}
        inviterName={joinInviterName}
        viaInvitation={joinViaInvitation}
        busy={joinConfirmBusy}
        onAnswer={(accept) => void answerJoinSas(accept)}
      />

      <MessageDialog
        open={pairRequests.length > 0 && securityAction === null}
        title="允许这台设备发起配对？"
        description={
          pairRequests[0]
            ? `${pairRequests[0].name || "未命名设备"} 想通过局域网与你配对。请确认下面的设备 ID 是你信任的设备；允许后它仍需要完成验证码核对。`
            : undefined
        }
        confirmLabel="允许配对"
        cancelLabel="拒绝"
        busy={pairRequestBusy}
        dismissible={false}
        onConfirm={() => void answerPairRequest(true)}
        onCancel={() => void answerPairRequest(false)}
      >
        {pairRequests[0] && (
          <div className="mt-4 rounded-xl border border-line bg-paper px-3 py-2.5 text-center">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">设备 ID</p>
            <p className="mt-1 break-all font-mono text-[11.5px] text-ink-soft">{pairRequests[0].device_id}</p>
          </div>
        )}
      </MessageDialog>

      <MessageDialog
        open={activeSas !== null && securityAction === null}
        title="请核对新设备的验证码"
        description={
          activeSas
            ? `新设备 ${shortDeviceId(activeSas.device_id)} 请求加入这个设备网络。请确认它显示的 6 位验证码与下方一致。`
            : undefined
        }
        dismissible={false}
        onConfirm={acknowledgeSas}
      >
        {activeSas && (
          <div className="mt-5 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-faint">一次性验证码</p>
            <p
              aria-label={`6 位验证码 ${activeSas.sas}`}
              className="mt-2 pl-[0.26em] font-mono text-[36px] font-semibold leading-none tracking-[0.26em] text-vermilion"
            >
              {activeSas.sas}
            </p>
            <p className="mt-3 text-[11.5px] text-muted">手机端也显示这组数字；核对一致后点“确认”。</p>
          </div>
        )}
      </MessageDialog>

      <ConfirmDialog
        open={securityAction !== null}
        title={
          securityAction?.kind === "rotate"
            ? "立即更新安全密钥？"
            : `移除 ${securityAction?.device.name || "未命名设备"}？`
        }
        description={
          securityAction?.kind === "rotate"
            ? `当前为第 ${status.epoch} 版密钥。确认后会生成第 ${status.epoch + 1} 版设备网络密钥，并发送给所有设备、通知服务器。旧版密钥将在保留期内继续保存。`
            : `该设备将无法再通过服务器同步本机内容，尚未发送的内容会被清除；密钥会更新为第 ${status.epoch + 1} 版。局域网直连不受影响，需单独解除。此操作无法撤销。`
        }
        confirmLabel={securityAction?.kind === "rotate" ? "确认更新" : "确认移除"}
        danger={securityAction?.kind === "revoke"}
        busy={securityBusy}
        onConfirm={() => void confirmSecurityAction()}
        onCancel={() => setSecurityAction(null)}
      />
    </div>
  );
}
