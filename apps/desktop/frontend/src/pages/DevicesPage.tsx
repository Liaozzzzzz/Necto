import { useCallback, useEffect, useRef, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { formatDateTime, formatRelativeTime, shortDeviceId } from "../lib/format";
import { cn } from "../lib/cn";
import type {
  DesktopDevice,
  DesktopInvitation,
  DesktopPairingPending,
  DesktopStatus,
  ToastTone,
} from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MessageDialog } from "../components/MessageDialog";

interface DevicesPageProps {
  status: DesktopStatus;
  onRefreshStatus: () => void | Promise<void>;
}

interface Notice {
  title: string;
  text: string;
  tone: ToastTone;
}

type PendingSecurityAction =
  | { kind: "rotate" }
  | { kind: "revoke"; device: DesktopDevice };

const platformNames: Record<number, string> = {
  0: "Windows",
  1: "macOS",
  2: "Linux",
  3: "Android",
  4: "NAS",
  5: "Web",
};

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
  lanProbing,
  onProbeLan,
}: {
  device: DesktopDevice;
  onAskRevoke: (device: DesktopDevice) => void;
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
                title={`mDNS: ${device.lan_address}${device.lan_last_success_ms ? ` · 上次成功 ${formatDateTime(device.lan_last_success_ms)}` : " · 点击做 QUIC 握手探测"}`}
                aria-label={`测试 LAN 直连 ${device.name || "未命名设备"}`}
                onClick={() => onProbeLan(device)}
              >
                {lanProbing ? "检测 LAN…" : "LAN 候选 · 测试"}
              </button>
            </>
          )}
          {!device.local && !device.online && device.last_seen_ms > 0 && (
            <>
              <span>·</span>
              <span>最近在线 {formatRelativeTime(device.last_seen_ms)}</span>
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
        <button
          type="button"
          className="shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-medium text-danger transition hover:bg-danger-soft"
          onClick={() => onAskRevoke(device)}
          aria-label={`移除设备 ${device.name || "未命名设备"}`}
        >
          移除
        </button>
      )}
    </li>
  );
}

export function DevicesPage({ status, onRefreshStatus }: DevicesPageProps) {
  const [devices, setDevices] = useState<DesktopDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [uri, setUri] = useState("");
  const [joining, setJoining] = useState(false);
  const [invite, setInvite] = useState<DesktopInvitation | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [pending, setPending] = useState<DesktopPairingPending[]>([]);
  const [acknowledgedSasIds, setAcknowledgedSasIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [securityAction, setSecurityAction] = useState<PendingSecurityAction | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [lanProbing, setLanProbing] = useState<string | null>(null);
  const baselineCount = useRef(0);
  const pendingSeen = useRef(false);
  const emptyPendingPolls = useRef(0);

  const loadDevices = useCallback(async () => {
    try {
      const next = await desktop.getDevices();
      setDevices(next);
    } catch (caught) {
      setNotice({ title: "读取设备失败", text: errorText(caught), tone: "danger" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices, status.paired, status.online]);

  const probeLan = useCallback(async (device: DesktopDevice) => {
    if (!device.lan_address) return;
    setLanProbing(device.device_id);
    try {
      const reachable = await desktop.probeLanPeer(device.device_id);
      setNotice({
        title: reachable ? "LAN 直连可用" : "LAN 直连未通过",
        text: reachable
          ? `LAN 直连握手成功：${device.name || "未命名设备"}`
          : `LAN 直连握手未通过：${device.name || "未命名设备"}`,
        tone: reachable ? "success" : "danger",
      });
    } catch (caught) {
      setNotice({ title: "LAN 检测失败", text: `LAN 直连失败：${errorText(caught)}`, tone: "danger" });
    } finally {
      setLanProbing(null);
    }
  }, []);

  useEffect(() => {
    const offDevices = desktop.onDevicesChanged(() => {
      void loadDevices();
      void onRefreshStatus();
    });
    return offDevices;
  }, [loadDevices, onRefreshStatus]);

  useEffect(() => {
    if (!invite) return;
    setNow(Date.now());
    const ticker = window.setInterval(() => setNow(Date.now()), 1000);
    const poller = window.setInterval(() => {
      void (async () => {
        try {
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
            setNotice({
              title: "新设备已加入",
              text: "新设备已加入并完成配对，现在可以给它发送剪贴板和文件。",
              tone: "success",
            });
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
              setNotice({
                title: "配对码已失效",
                text: "新设备未完成配对，这个配对码已失效。请重新生成配对码。",
                tone: "danger",
              });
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
  }, [invite, onRefreshStatus]);

  useEffect(() => {
    setAcknowledgedSasIds((current) => {
      if (current.length === 0) return current;
      const live = current.filter((id) => pending.some((item) => item.device_id === id));
      return live.length === current.length ? current : live;
    });
  }, [pending]);

  async function handleJoin() {
    const candidate = uri.trim();
    if (!candidate || joining) return;
    setJoining(true);
    setNotice(null);
    try {
      const result = await desktop.joinHub(candidate);
      setUri("");
      setNotice({
        title: "配对成功",
        text: `配对成功。已连接到 ${result.hub_url}，SAS ${result.sas}，epoch ${result.epoch}。同步引擎正在启动。`,
        tone: "success",
      });
      await onRefreshStatus();
      await loadDevices();
    } catch (caught) {
      setNotice({ title: "配对失败", text: errorText(caught), tone: "danger" });
    } finally {
      setJoining(false);
    }
  }

  async function handleInvite() {
    if (inviteBusy) return;
    setInviteBusy(true);
    setNotice(null);
    try {
      const next = await desktop.createPairingInvitation();
      baselineCount.current = devices.length;
      pendingSeen.current = false;
      emptyPendingPolls.current = 0;
      setAcknowledgedSasIds([]);
      setPending([]);
      setInvite(next);
      setNow(Date.now());
    } catch (caught) {
      setNotice({ title: "生成配对码失败", text: errorText(caught), tone: "danger" });
    } finally {
      setInviteBusy(false);
    }
  }

  async function copyInvite() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.uri);
      setNotice({
        title: "配对码已复制",
        text: "请在另一台设备上打开 Necto，选择“加入现有 knot”并粘贴。",
        tone: "success",
      });
    } catch {
      setNotice({ title: "无法复制配对码", text: "无法访问剪贴板，请手动选中配对码后复制。", tone: "info" });
    }
  }

  async function confirmSecurityAction() {
    if (!securityAction || securityBusy) return;
    setSecurityBusy(true);
    setNotice(null);
    try {
      if (securityAction.kind === "rotate") {
        const epoch = await desktop.rotateKey();
        setNotice({
          title: "密钥已轮换",
          text: `密钥已轮换到 epoch ${epoch}，新 KeyGrant 已发送给成员。`,
          tone: "success",
        });
      } else {
        const name = securityAction.device.name || "未命名设备";
        const epoch = await desktop.revokeDevice(securityAction.device.device_id);
        setNotice({ title: "设备已移除", text: `已移除 ${name} 并轮换到 epoch ${epoch}。`, tone: "success" });
      }
      setSecurityAction(null);
      await loadDevices();
      await onRefreshStatus();
    } catch (caught) {
      setNotice({ title: "操作未完成", text: errorText(caught), tone: "danger" });
      setSecurityAction(null);
    } finally {
      setSecurityBusy(false);
    }
  }

  const remaining = invite ? Math.max(0, invite.expires_at_ms - now) : 0;
  const remainingMinutes = Math.floor(remaining / 60000);
  const remainingSeconds = Math.floor((remaining % 60000) / 1000);
  const local = devices.find((device) => device.local);
  const onlinePeers = devices.filter((device) => !device.local && device.online).length;
  const activeSas = pending.find((item) => !acknowledgedSasIds.includes(item.device_id)) ?? null;

  function acknowledgeSas() {
    if (!activeSas) return;
    setAcknowledgedSasIds((ids) =>
      ids.includes(activeSas.device_id) ? ids : [...ids, activeSas.device_id],
    );
  }

  function reviewSas() {
    const first = pending[0];
    if (!first) return;
    setAcknowledgedSasIds((ids) => ids.filter((id) => id !== first.device_id));
  }

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="DEVICES · 设备"
        title={
          status.paired ? (
            <>这根绳上，<em className="not-italic text-vermilion">不止你一个。</em></>
          ) : (
            <>把下一根线，<em className="not-italic text-vermilion">接到这里。</em></>
          )
        }
        description={
          status.paired
            ? "在这里管理已加入的设备和配对邀请；需要发送或追踪文件时，请到“文件历史”页使用文件投递。"
            : "这台设备还没有加入 knot。从一台已配对的设备生成配对码，在下面粘贴即可完成 SAS/二维码配对。"
        }
      />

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
              <dt className="text-[10.5px] text-faint">密钥 epoch</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.paired ? `epoch ${status.epoch}` : "—"}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">本机历史</dt>
              <dd className="mt-1 font-medium text-ink-soft">{status.history_count} 条</dd>
            </div>
            <div>
              <dt className="text-[10.5px] text-faint">最近捕获</dt>
              <dd className="mt-1 font-medium text-ink-soft">
                {status.last_capture_ms ? formatDateTime(status.last_capture_ms) : "尚未捕获"}
              </dd>
            </div>
          </dl>
        </section>

        <section className={cn(panel, "p-6")}>
          <p className={eyebrow}>LINK · 连接</p>
          <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
            {status.paired ? status.online ? "已系在同一个 knot 上" : "正在寻找 hub…" : "从另一台设备加入"}
          </h2>
          <dl className="mt-5 space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">Hub 地址</dt>
              <dd className="max-w-[240px] truncate font-mono text-[11px] text-ink-soft" title={status.hub_url || undefined}>
                {status.hub_url || (status.hub_enabled ? "未配置" : "已禁用")}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">传输状态</dt>
              <dd className={cn("inline-flex items-center gap-1.5 font-medium", status.online ? "text-moss" : "text-faint")}>
                <span className={cn("size-1.5 rounded-full", status.online ? "bg-moss" : "bg-faint")} />
                {status.online
                  ? status.transport === "quic"
                    ? "QUIC · 同步中"
                    : "WSS 回退 · 同步中"
                  : status.paired
                    ? "离线重连中"
                    : "未接入"}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-paper px-3.5 py-3 text-[12px]">
              <dt className="text-muted">远端设备</dt>
              <dd className="font-medium text-ink-soft">{devices.filter((device) => !device.local).length} 台</dd>
            </div>
          </dl>
          {status.sync_note && <p className="mt-4 text-[11px] leading-relaxed text-faint">{status.sync_note}</p>}
        </section>
      </div>

      {!status.paired && (
        <section className={cn(panel, "mt-5 p-6")} aria-labelledby="pair-join-title">
          <p className={eyebrow}>PAIR · 加入现有 knot</p>
          <h2 id="pair-join-title" className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
            粘贴可信设备给出的配对码
          </h2>
          <p className="mt-2 max-w-[720px] text-[12px] leading-relaxed text-muted">
            在已经受信任的设备上打开“设备 → 配对新设备”，复制以 <code className="rounded bg-paper-deep px-1.5 py-0.5 font-mono text-[10.5px]">necto://pair</code> 开头的配对码，粘贴到这里。配对码有效期 5 分钟，只能使用一次。
          </p>
          <div className="mt-4 flex flex-col gap-3">
            <label htmlFor="pair-uri" className="text-xs font-semibold text-ink-soft">配对码</label>
            <textarea
              id="pair-uri"
              value={uri}
              onChange={(event) => setUri(event.target.value)}
              placeholder="necto://pair?v=1&knot=..."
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
          </div>
        </section>
      )}

      {status.paired && (
        <section className={cn(panel, "mt-5 overflow-hidden p-6")} aria-labelledby="pair-invite-title">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-[620px]">
              <p className={eyebrow}>PAIR · 配对新设备</p>
              <h2 id="pair-invite-title" className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
                给新设备发一把一次性钥匙
              </h2>
              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                生成后把配对码交给新设备。配对码只在本机内存中保留 5 分钟，不在日志或磁盘留下明文 token。
              </p>
            </div>
            <button type="button" className={buttonSecondary} onClick={() => void handleInvite()} disabled={!status.online || inviteBusy}>
              <Icon name={inviteBusy ? "spinner" : "spark"} size={15} className={inviteBusy ? "animate-spin" : ""} />
              {invite ? "重新生成" : "生成配对码"}
            </button>
          </div>

          {invite && (
            <div className="mt-5 rounded-2xl border border-line/80 bg-paper p-4">
              {invite.qr_data_url && (
                <div className="mb-4 flex justify-center">
                  <img
                    src={invite.qr_data_url}
                    alt="配对二维码"
                    className="size-[240px] rounded-2xl border border-line bg-white p-3"
                  />
                </div>
              )}
              <div className="mb-2 flex items-center justify-between gap-3">
                <label htmlFor="pair-invite-uri" className="text-[11px] font-semibold text-ink-soft">一次性配对码</label>
                <span className={cn("text-[10.5px] font-medium", remaining > 0 ? "text-muted" : "text-danger")}>
                  {remaining > 0 ? `${remainingMinutes}:${remainingSeconds.toString().padStart(2, "0")} 后失效` : "已失效，请重新生成"}
                </span>
              </div>
              <textarea
                id="pair-invite-uri"
                readOnly
                value={invite.uri}
                className={cn(inputClass, "min-h-[96px] resize-y font-mono text-[10.5px] leading-[1.7]")}
                onFocus={(event) => event.currentTarget.select()}
              />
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

      <section className={cn(panel, "mt-5 overflow-hidden")}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div>
            <p className={eyebrow}>PEERS · 设备列表</p>
            <h2 className="mt-1 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
              {devices.length > 0 ? `${devices.length} 台设备` : loading ? "正在读取…" : "还没有设备"}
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
                轮换密钥
              </button>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1 text-[10.5px] text-muted">
              <Icon name="shield" size={12} />
              {status.paired ? "端到端加密" : "加入后可同步"}
            </span>
          </div>
        </div>
        <div className="px-5 py-5">
          {devices.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-paper/50 px-5 py-9 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-paper-deep text-muted"><Icon name="devices" size={25} /></span>
              <p className="mt-4 font-display text-[20px] font-semibold text-ink">还没读到设备</p>
              <p className="mt-1.5 max-w-[360px] text-[11.5px] leading-relaxed text-muted">刷新页面后再试；配对新设备后这里会出现它的名称、平台和在线状态。</p>
            </div>
          ) : (
            <ul className="grid gap-2.5 md:grid-cols-2">
              {devices.map((device) => (
                <DeviceRow
                  key={device.device_id}
                  device={device}
                  lanProbing={lanProbing === device.device_id}
                  onProbeLan={probeLan}
                  onAskRevoke={(target) => setSecurityAction({ kind: "revoke", device: target })}
                />
              ))}
            </ul>
          )}
        </div>
      </section>

      <MessageDialog
        open={notice !== null && securityAction === null}
        title={notice?.title ?? ""}
        description={notice?.text}
        tone={notice?.tone ?? "info"}
        onConfirm={() => setNotice(null)}
      />

      <MessageDialog
        open={activeSas !== null && notice === null && securityAction === null}
        title="请核对新设备的验证码"
        description={
          activeSas
            ? `新设备 ${shortDeviceId(activeSas.device_id)} 请求加入这个 knot。请确认它显示的 6 位验证码与下方一致。`
            : undefined
        }
        dismissible={false}
        onConfirm={acknowledgeSas}
      >
        {activeSas && (
          <div className="mt-5 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-faint">SAS · 一次性验证码</p>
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
            ? "立即轮换密钥？"
            : `移除 ${securityAction?.device.name || "未命名设备"}？`
        }
        description={
          securityAction?.kind === "rotate"
            ? `当前 epoch ${status.epoch}。确认后会生成 epoch ${status.epoch + 1} 的新 knot key，把 KeyGrant 发给所有成员并通知 hub；旧 epoch 的 key 仍按保留期保存。`
            : `该设备会立即失去成员资格，未投递的队列会被清理，并轮换到 epoch ${status.epoch + 1}；它无法解密之后的内容。此操作不能撤销。`
        }
        confirmLabel={securityAction?.kind === "rotate" ? "确认轮换" : "确认移除"}
        danger={securityAction?.kind === "revoke"}
        busy={securityBusy}
        onConfirm={() => void confirmSecurityAction()}
        onCancel={() => setSecurityAction(null)}
      />
    </div>
  );
}
