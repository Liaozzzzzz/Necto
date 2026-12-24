import { useEffect, useState } from "react";
import { desktop, errorText } from "../lib/bridge";
import { cn } from "../lib/cn";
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
  const [creatingLocal, setCreatingLocal] = useState(false);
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
      setError(errorText(caught));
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
    if (!candidate || joining) return;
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

  async function createLocalGroup() {
    if (creatingLocal || joining) return;
    setCreatingLocal(true);
    setError(null);
    try {
      await desktop.createLocalGroup();
      await onConnected();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setCreatingLocal(false);
    }
  }

  return (
    <div className="relative z-10 flex h-full min-h-0 bg-paper">
      <WindowChromeOverlay platform={status.platform} trayAvailable={status.tray_available} />
      <aside className="relative hidden w-[286px] shrink-0 flex-col justify-between overflow-hidden bg-pine-950 px-8 pb-8 pt-16 text-paper md:flex">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_15%_-5%,rgba(214,90,58,0.22),transparent_57%)]" />
        <div className="relative">
          <Brand />
          <p className="mt-7 max-w-[190px] font-display text-[22px] font-medium leading-snug tracking-[-0.02em] text-paper/90">
            连接这台电脑到服务器。
          </p>
        </div>
        <div className="relative space-y-2.5 text-[11px] leading-relaxed text-paper/45">
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-paper/30">连接之前</p>
          <p>不会读取或监听剪贴板</p>
          <p>不会启动同步与文件传输</p>
          <p>配对时只查找提供配对码的设备</p>
        </div>
      </aside>

      <main className="min-h-0 flex-1 overflow-y-auto px-8 py-12">
        <div className="mx-auto flex min-h-full w-full max-w-[620px] flex-col justify-center">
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
            {status.revoked ? "已移除 · 等待重新配对" : "未连接服务器 · 未开始监听"}
          </div>
          <section className={cn(panel, "p-7")} aria-labelledby="connect-title">
            <p className={eyebrow}>PAIR · 配对</p>
            <h1
              id="connect-title"
              className="mt-1.5 font-display text-[30px] font-semibold tracking-[-0.035em] text-ink"
            >
              连接这台电脑到服务器
            </h1>
            <p className="mt-2.5 max-w-[540px] text-[12.5px] leading-relaxed text-muted">
              在一台已经配对的设备上打开 Necto，在“设备”页生成并复制配对码，再粘贴到下方。
              同一局域网内即使服务器暂时离线也能配对；配对后先走局域网直连同步，
              服务器恢复后会自动补同步。
            </p>

            <label htmlFor="connect-uri" className="mt-5 block text-xs font-semibold text-ink-soft">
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
              disabled={joining}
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
                disabled={joining || !uri.trim()}
                onClick={() => void join()}
              >
                <Icon name={joining ? "spinner" : "shield"} size={15} className={joining ? "animate-spin" : ""} />
                {joining ? "正在配对…" : "配对并连接"}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                disabled={joining}
                onClick={() => void pasteFromClipboard()}
              >
                <Icon name="copy" size={14} />
                从剪贴板粘贴
              </button>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-muted">
              配对码有效期 5 分钟，只能使用一次。配对成功后才会开始监听剪贴板并同步。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-line/60 pt-4">
              <button
                type="button"
                className={buttonSecondary}
                disabled={creatingLocal || joining}
                onClick={() => void createLocalGroup()}
              >
                {creatingLocal ? "正在创建…" : "创建仅局域网设备网络"}
              </button>
              <span className="text-[10.5px] leading-relaxed text-muted">
                没有服务器也可以先创建。另一台设备仍可通过配对码加入。
              </span>
            </div>
          </section>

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
