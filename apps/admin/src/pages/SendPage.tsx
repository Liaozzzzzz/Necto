import { useEffect, useRef, useState, type FormEvent } from "react";
import type { MemberSession } from "@necto/core-ts";
import { Icon } from "../components/Icon";
import { PageHeader, PanelHeading, StatusBadge } from "../components/Ui";
import { buttonPrimary, buttonQuiet, eyebrowLight, panel } from "../components/uiStyles";
import { cn } from "../lib/cn";
import { shortId } from "../lib/format";
import {
  clearMemberState, loadMemberState, type StoredMemberState,
} from "../lib/member";
import {
  connectStoredMember, currentAdminHubUrl, persistMemberSequence, unlockWithPairingUri,
} from "../lib/memberAccess";

type Phase = "loading" | "locked" | "connecting" | "ready";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The browser must become a knot member (`platform=web`) before it can send.
 * Admin login (Bearer token) is intentionally independent from this state. */
export function SendPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [member, setMember] = useState<StoredMemberState | null>(null);
  const [session, setSession] = useState<MemberSession | null>(null);
  const [uri, setUri] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sessionRef = useRef<MemberSession | null>(null);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const state = await loadMemberState();
        if (cancelled) return;
        if (!state) { setPhase("locked"); return; }
        setMember(state);
        setPhase("connecting");
        try {
          const opened = await connectStoredMember(state);
          if (cancelled) { opened.close(); return; }
          setSession(opened);
          setPhase("ready");
        } catch (caught) {
          if (!cancelled) { setError(`已保存的 Web 成员暂时无法连接：${errorText(caught)}`); setPhase("locked"); }
        }
      } catch (caught) {
        if (!cancelled) { setError(`无法读取此浏览器的成员状态：${errorText(caught)}`); setPhase("locked"); }
      }
    })();
    return () => {
      cancelled = true;
      sessionRef.current?.close();
      sessionRef.current = null;
    };
  }, []);

  async function retryStored() {
    if (!member || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      setPhase("connecting");
      const opened = await connectStoredMember(member);
      if (sessionRef.current) sessionRef.current.close();
      setSession(opened);
      setPhase("ready");
    } catch (caught) {
      setError(`连接 hub 失败：${errorText(caught)}`);
      setPhase("locked");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlock(event: FormEvent) {
    event.preventDefault();
    if (busy || !uri.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const unlocked = await unlockWithPairingUri(uri.trim(), {
        hubUrl: currentAdminHubUrl(),
        timeoutMs: 15_000,
        confirmSAS: (sas) => window.confirm(
          `请核对可信设备上显示的 SAS 码：${sas}\n\n确认两边一致后继续。`,
        ),
      });
      if (sessionRef.current) sessionRef.current.close();
      setMember(unlocked.state);
      setSession(unlocked.session);
      setPhase("ready");
      setUri("");
      setNotice(`已解锁为 Web 成员 ${shortId(Array.from(unlocked.state.identity.deviceId).map((b) => b.toString(16).padStart(2, "0")).join(""))}。`);
    } catch (caught) {
      setError(`配对解锁失败：${errorText(caught)}`);
      // Pairing may have completed and stored the new identity before the
      // follow-up member connection failed. Keep the saved state visible so
      // the user can retry instead of generating a second browser identity.
      try { const saved = await loadMemberState(); if (saved) setMember(saved); } catch { /* show pairing error */ }
      setPhase("locked");
    } finally {
      setBusy(false);
    }
  }

  async function handleForget() {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      sessionRef.current?.close();
      sessionRef.current = null;
      setSession(null);
      setMember(null);
      await clearMemberState();
      setPhase("locked");
      setNotice("已清除此浏览器的 Web 成员密钥；请在可信设备上移除旧 web 成员。");
    } catch (caught) {
      setError(`清除浏览器成员状态失败：${errorText(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    if (!session || !member || busy || !text.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await session.sendClipPut(text);
      const next = await persistMemberSequence(member, session.nextSequence);
      setMember(next);
      setText("");
      setNotice(`已发送到全部设备 · seq ${result.seq} · epoch ${result.epoch} · msg ${shortId(Array.from(result.msgId).map((b) => b.toString(16).padStart(2, "0")).join(""))}`);
    } catch (caught) {
      setError(`发送失败：${errorText(caught)}`);
    } finally {
      setBusy(false);
    }
  }

  const ready = phase === "ready" && session !== null;
  const deviceIdHex = member ? Array.from(member.identity.deviceId).map((b) => b.toString(16).padStart(2, "0")).join("") : "";

  return (
    <>
      <PageHeader
        eyebrow="SEND · 发送"
        title={<>发送之前，<em>先成为成员。</em></>}
        description="管理员账号只解锁只读面板。浏览器只有经过 SAS 配对成为 Web 成员，才能用 knot_key 加密并签名内容。"
        actions={<StatusBadge tone={ready ? "success" : "warning"}>{ready ? "已解锁" : "未解锁"}</StatusBadge>}
      />

      {error && (
        <div className="mb-5 flex items-start gap-3 rounded-[14px] border border-[#e9c2b9] bg-danger-soft px-4 py-3.5 text-xs text-danger" role="alert">
          <Icon name="alert" size={20} className="mt-0.5 shrink-0" />
          <p className="leading-[1.6]">{error}</p>
        </div>
      )}
      {notice && (
        <div className="mb-5 rounded-[14px] border border-line bg-moss-soft px-4 py-3.5 text-xs text-[#376149]" role="status">
          {notice}
        </div>
      )}

      {!member ? (
        <section className={panel} aria-labelledby="send-unlock-title">
          <PanelHeading
            title="用可信设备配对解锁"
            description="在已加入 knot 的设备上运行 necto pair invite --sas，把打印出的 necto://pair URI 粘贴到这里。浏览器会生成自己的身份并收到封装的 knot_key。"
          />
          <form onSubmit={handleUnlock} className="flex flex-col gap-3">
            <label htmlFor="pair-uri" className="text-xs font-semibold text-ink-soft">配对 URI</label>
            <textarea
              id="pair-uri"
              className="min-h-[110px] w-full resize-y rounded-[12px] border border-line bg-[#fffdf8] p-3 font-mono text-[11px] leading-[1.7] text-ink outline-none focus:border-pine-700"
              value={uri}
              onChange={(e) => setUri(e.target.value)}
              placeholder="necto://pair?exp=...&knot=...&inv=...&t=...&v=1"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className={buttonPrimary} disabled={busy || !uri.trim()}>
                {busy ? "正在配对…" : "配对并解锁"} <Icon name="lock" size={16} />
              </button>
              <span className="text-[11px] leading-[1.6] text-muted">配对通过当前站点的 /ws/v1 进行；确认两侧显示的 SAS 一致后才会发出 confirm_C。</span>
            </div>
          </form>
        </section>
      ) : (
        <>
          <section className={cn(panel, "mb-5")} aria-labelledby="send-ready-title">
            <PanelHeading
              title={ready ? "Web 成员已解锁" : "Web 成员已保存，等待连接"}
              description="私钥与封装的 wrap_C 只保存在本浏览器的 IndexedDB；knot_key 仅在页面内存中。"
              action={<button type="button" className={buttonQuiet} onClick={() => void handleForget()} disabled={busy}>忘记此浏览器</button>}
            />
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-2">
              <div><dt className="text-muted">Web 成员 device_id</dt><dd className="mt-1 break-all font-mono text-[10.5px] text-ink-soft">{deviceIdHex}</dd></div>
              <div><dt className="text-muted">Hub</dt><dd className="mt-1 break-all text-ink-soft">{member.hub.url}</dd></div>
              <div><dt className="text-muted">当前 epoch</dt><dd className="mt-1 text-ink-soft">{session ? session.currentEpoch() : "—"}</dd></div>
              <div><dt className="text-muted">下一条 seq</dt><dd className="mt-1 text-ink-soft">{session ? session.nextSequence : member.nextSeq}</dd></div>
            </dl>
            {phase === "connecting" && <p className="mt-4 text-xs text-muted">正在连接 hub…</p>}
            {phase === "locked" && (
              <div className="mt-4 flex items-center gap-3">
                <button type="button" className={buttonPrimary} onClick={() => void retryStored()} disabled={busy}>重试连接</button>
                <span className="text-[11px] text-muted">如果刚完成配对，可信设备可能还在发送成员准入；稍后重试即可。</span>
              </div>
            )}
          </section>

          <section className={panel} aria-labelledby="send-composer-title">
            <PanelHeading
              title="发送剪贴板"
              description="输入文本后，用当前 epoch 的 knot_key 加密并签名 Envelope，经 /ws/v1 发给全部设备。"
              action={<span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-muted"><Icon name={ready ? "check" : "lock"} size={14} /> {ready ? "已解锁" : "未连线"}</span>}
            />
            <form onSubmit={handleSend}>
              <label htmlFor="send-text" className="mb-2 block text-[11px] font-semibold text-muted">文本内容</label>
              <textarea
                id="send-text"
                className="block min-h-[150px] w-full resize-y rounded-[10px] border border-line bg-[#fffdf8]/75 p-[13px] text-[13px] leading-[1.7] text-ink disabled:opacity-70"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="输入要同步到设备的文字…"
                disabled={!ready || busy}
              />
              <div className="mt-[13px] flex flex-col items-start gap-3 text-[11px] text-muted sm:flex-row sm:items-center sm:justify-between">
                <span>收件人：全部设备</span>
                <button type="submit" className={cn(buttonPrimary, "min-w-[152px]")} disabled={!ready || busy || !text.trim()}>
                  {busy ? "发送中…" : "发送"} <Icon name="send" size={17} />
                </button>
              </div>
            </form>
            <p className="mt-4 flex items-start gap-[7px] text-[11px] leading-[1.6] text-muted">
              <Icon name="shield" size={15} className="mt-0.5 shrink-0" />
              文本只在浏览器里加密后发送；NAS 只存签名后的 Envelope 密文。登录 token 不会被用于发送。
            </p>
          </section>

          <section className={cn(panel, "mt-5")} aria-labelledby="send-steps-title">
            <PanelHeading title="解锁后的状态" description="这个浏览器现在是一个普通的 knot 成员。" />
            <ul className="m-0 list-disc pl-5 text-[11px] leading-[1.8] text-muted">
              <li>刷新页面后会用 IndexedDB 中的身份私钥重新解封 wrap_C，无需再次配对。</li>
              <li>收到新的 KeyGrant 会自动安装到内存 KeyRing 并回 KeyAck。</li>
              <li>如需轮换 epoch 或撤销这个 web 成员，请在可信设备上运行对应的 necto 命令。</li>
            </ul>
          </section>
        </>
      )}

      <section className="relative mt-5 overflow-hidden rounded-[21px] bg-linear-to-br from-pine-900 via-[#1b4236] to-[#173a30] px-6 py-6 text-paper shadow-[0_18px_42px_rgb(13_32_26/0.15)]">
        <p className={cn(eyebrowLight, "mb-1 text-[8px]")}>MEMBER-GATED CHANNEL</p>
        <p className="max-w-[820px] text-xs leading-[1.8] text-paper/70">
          管理员登录凭据不能代替成员密钥。没有完成 SAS 配对时，发送表单保持禁用；页面不会提供仅凭登录就能发送的绕过接口。
        </p>
      </section>
    </>
  );
}
