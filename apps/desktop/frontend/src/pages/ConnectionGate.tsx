import { useEffect, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { cn } from "../lib/cn";
import { shortDeviceId } from "../lib/format";
import type { DesktopPairRequest, DesktopStatus } from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Brand } from "../components/Brand";
import { Icon } from "../components/Icon";
import { WindowChromeOverlay } from "../components/WindowChrome";
import { JoinSasDialog } from "../components/JoinSasDialog";
import { MessageDialog } from "../components/MessageDialog";

interface ConnectionGateProps {
  status: DesktopStatus;
  onConnected: () => void | Promise<void>;
}

/**
 * The desktop mirror of the mobile app's pre-pairing screen. Until this device
 * has joined a server it is only a connection entry: the full shell (and with it
 * clipboard capture, history, devices and settings) stays out of reach.
 */
export function ConnectionGate({ status, onConnected }: ConnectionGateProps) {
  const [uri, setUri] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinSas, setJoinSas] = useState<string | null>(null);
  const [joinInviterName, setJoinInviterName] = useState<string | null>(null);
  const [joinConfirmBusy, setJoinConfirmBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lanError, setLanError] = useState<string | null>(null);
  const [pairingLan, setPairingLan] = useState<string | null>(null);
  const [pairRequests, setPairRequests] = useState<DesktopPairRequest[]>([]);
  const [pairRequestBusy, setPairRequestBusy] = useState(false);
  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const next = await desktop.pendingPairRequests();
        if (!stopped) setPairRequests(next);
      } catch {
        // Runtime not ready yet.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  async function answerPairRequest(accept: boolean) {
    const request = pairRequests[0];
    if (!request || pairRequestBusy) return;
    setPairRequestBusy(true);
    try {
      await desktop.answerPairRequest(request.device_id, accept);
      setPairRequests((current) => current.filter((item) => item.device_id !== request.device_id));
      if (accept) await onConnected();
    } catch (caught) {
      setLanError(errorText(caught));
    } finally {
      setPairRequestBusy(false);
    }
  }

  useEffect(() => {
    // JoinHub blocks while the user compares the six-digit code. The modal is
    // rendered here in the unpaired gate; no native OS message box is used.
    return desktop.onPairingJoinSas((sas, inviterName) => {
      setJoinConfirmBusy(false);
      setJoinSas(sas);
      setJoinInviterName(inviterName ?? null);
    });
  }, []);

  async function join() {
    const candidate = uri.trim();
    if (!candidate || joining || pairingLan !== null) return;
    setJoining(true);
    setJoinSas(null);
    setJoinInviterName(null);
    setError(null);
    try {
      await desktop.joinHub(candidate);
      setUri("");
      await onConnected();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setJoining(false);
      setJoinSas(null);
      setJoinInviterName(null);
      setJoinConfirmBusy(false);
    }
  }

  async function answerJoinSas(accept: boolean) {
    if (joinConfirmBusy) return;
    setJoinConfirmBusy(true);
    setJoinSas(null);
    try {
      await desktop.answerPairingConfirmation(accept);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setJoinConfirmBusy(false);
    }
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard?.readText?.();
      if (!text || !text.trim()) {
        setError("剪贴板中没有文本。请先在已配对的设备上复制配对码。");
        return;
      }
      setUri(text.trim());
      setError(null);
    } catch {
      setError("无法读取系统剪贴板，请直接在框中粘贴配对码。");
    }
  }

  async function pairLan(deviceID: string) {
    if (joining || pairingLan !== null) return;
    setPairingLan(deviceID);
    setJoinSas(null);
    setJoinInviterName(null);
    setJoinConfirmBusy(false);
    setLanError(null);
    try {
      await desktop.pairLanDiscovered(deviceID);
      setUri("");
      await onConnected();
    } catch (caught) {
      setLanError(errorText(caught));
    } finally {
      setPairingLan(null);
      setJoinSas(null);
      setJoinInviterName(null);
      setJoinConfirmBusy(false);
    }
  }

  const lanDevices = status.lan_devices ?? [];

  return (
    <div className="relative z-10 flex h-full min-h-0 bg-paper">
      <WindowChromeOverlay platform={status.platform} trayAvailable={status.tray_available} />
      <aside className="relative hidden w-[286px] shrink-0 flex-col justify-between overflow-hidden bg-pine-950 px-8 pb-8 pt-16 text-paper md:flex">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_15%_-5%,rgba(214,90,58,0.22),transparent_57%)]" />
        <div className="relative">
          <Brand />
          <p className="mt-7 max-w-[190px] font-display text-[22px] font-medium leading-snug tracking-[-0.02em] text-paper/90">
            连接这台电脑到设备网络。
          </p>
        </div>
        <div className="relative space-y-2.5 text-[11px] leading-relaxed text-paper/45">
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-paper/30">连接之前</p>
          <p>不会读取或监听剪贴板</p>
          <p>不会启动同步与文件传输</p>
          <p>只查找同一局域网内的设备或有效配对码</p>
        </div>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto px-8 py-12">
        <div className="mx-auto flex min-h-full w-full max-w-[920px] flex-col justify-center">
          {status.revoked && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2.5 rounded-2xl border border-danger/20 bg-danger-soft px-4 py-3 text-[12px] leading-relaxed text-danger"
            >
              <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
              <span>
                这台设备已从设备网络中移除，与服务器的连接已断开。请联系管理员重新获取配对码后再连接。
              </span>
            </div>
          )}
          <div className="mb-5 flex items-center gap-2 text-[11px] text-muted">
            <span className={cn("size-2 rounded-full", status.revoked ? "bg-danger" : "bg-gold")} />
            {status.revoked ? "已移除 · 等待重新配对" : "未配对 · 未开始监听"}
          </div>
          <header className="mb-5">
            <p className={eyebrow}>PAIR · 配对</p>
            <h1
              id="connect-title"
              className="mt-1.5 font-display text-[30px] font-semibold tracking-[-0.035em] text-ink"
            >
              连接这台电脑到设备网络
            </h1>
            <p className="mt-2.5 max-w-[540px] text-[12.5px] leading-relaxed text-muted">
              两个入口任选其一：同一局域网内直接选择附近的设备，或者使用另一台设备给出的配对码。
              配对时都会核对 6 位验证码。
            </p>
          </header>

          <div className="grid items-start gap-5 lg:grid-cols-2">
            <section className={cn(panel, "p-6")} aria-labelledby="lan-pair-title">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-pine-100 text-pine-700">
                  <Icon name="devices" size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className={eyebrow}>LAN · 局域网直连</p>
                      <h2
                        id="lan-pair-title"
                        className="mt-1 font-display text-[20px] font-semibold tracking-[-0.025em] text-ink"
                      >
                        与附近的设备直接配对
                      </h2>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-2.5 py-1 text-[10.5px] text-muted">
                      <Icon name="devices" size={12} />
                      发现 {lanDevices.length} 台
                    </span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-muted">
                    同一 Wi-Fi 内已打开 Necto 的设备会列在这里。点击配对并核对验证码后，会自动创建本地连接。
                  </p>
                </div>
              </div>
              {lanError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-[11.5px] leading-relaxed text-danger"
                >
                  <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
                  <span className="break-words">{lanError}</span>
                </div>
              )}
              {lanDevices.length === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-line-strong bg-paper/60 px-3.5 py-3 text-[11px] leading-relaxed text-muted">
                  正在查找局域网内的 Necto 设备。请确认另一台设备已打开 Necto，并与这台电脑连接同一个 Wi-Fi。
                </p>
              ) : (
                <ul className="mt-4 grid gap-2" aria-label="可点击配对的局域网设备">
                  {lanDevices.map((lan) => (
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
                        disabled={joining || pairingLan !== null}
                        onClick={() => void pairLan(lan.device_id)}
                        aria-label={`通过局域网与设备 ${shortDeviceId(lan.device_id)} 配对`}
                      >
                        {pairingLan === lan.device_id ? "正在配对…" : "配对"}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={cn(panel, "p-6")} aria-labelledby="code-pair-title">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-vermilion-soft text-vermilion-dark">
                  <Icon name="shield" size={18} />
                </span>
                <div className="min-w-0">
                  <p className={eyebrow}>PAIR CODE · 配对码</p>
                  <h2
                    id="code-pair-title"
                    className="mt-1 font-display text-[20px] font-semibold tracking-[-0.025em] text-ink"
                  >
                    使用配对码加入设备网络
                  </h2>
                  <p className="mt-2 text-[11px] leading-relaxed text-muted">
                    在已配对的设备上生成配对码，粘贴到下方。同一 Wi-Fi 内即使服务器暂时离线也能配对。
                  </p>
                </div>
              </div>
              <label htmlFor="connect-uri" className="mt-4 block text-xs font-semibold text-ink-soft">
                配对码
              </label>
              <textarea
                id="connect-uri"
                value={uri}
                onChange={(event) => {
                  setUri(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="粘贴配对码"
                className={cn(inputClass, "mt-2 min-h-[112px] resize-y font-mono text-[11px] leading-[1.7]")}
                disabled={joining || pairingLan !== null}
                spellCheck={false}
                autoComplete="off"
                autoFocus
              />

              {error && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-[11.5px] leading-relaxed text-danger"
                >
                  <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
                  <span className="break-words">{error}</span>
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  className={buttonPrimary}
                  disabled={joining || pairingLan !== null || !uri.trim()}
                  onClick={() => void join()}
                >
                  <Icon name={joining ? "spinner" : "shield"} size={15} className={joining ? "animate-spin" : ""} />
                  {joining ? "正在配对…" : "配对并连接"}
                </button>
                <button
                  type="button"
                  className={buttonSecondary}
                  disabled={joining || pairingLan !== null}
                  onClick={() => void pasteFromClipboard()}
                >
                  <Icon name="copy" size={14} />
                  从剪贴板粘贴
                </button>
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-muted">
                配对码有效期 5 分钟，只能使用一次。配对成功后才会开始监听剪贴板并同步。
              </p>
            </section>
          </div>

          <p className="mt-5 text-center text-[10.5px] leading-relaxed text-faint">
            Necto Desktop · v{status.version} · 本地优先，端到端加密
          </p>
        </div>
      </main>

      <JoinSasDialog
        sas={joinSas}
        inviterName={joinInviterName}
        busy={joinConfirmBusy}
        onAnswer={(accept) => void answerJoinSas(accept)}
      />
      <MessageDialog
        open={pairRequests.length > 0}
        title="允许这台设备发起配对？"
        description={
          pairRequests[0]
            ? `${pairRequests[0].name || "未命名设备"} 想通过局域网与你配对。请核对设备 ID；允许后它仍需要完成验证码核对。`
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
          <p className="mt-3 break-all rounded-xl border border-line bg-paper px-3 py-2 text-center font-mono text-[11px] text-muted">
            {pairRequests[0].device_id}
          </p>
        )}
      </MessageDialog>
    </div>
  );
}
