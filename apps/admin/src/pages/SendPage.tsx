import { useEffect, useRef, useState, type FormEvent } from "react";
import type { MemberSession } from "@necto/core-ts";
import type { DeviceItem } from "@necto/web-shared";
import { Icon } from "../components/Icon";
import { PageHeader, PanelHeading, StatusBadge } from "../components/Ui";
import {
  ConfirmSasDialog, type ConfirmSasPrompt,
} from "../components/ConfirmSasDialog";
import { buttonPrimary, buttonQuiet, eyebrowLight, panel } from "../components/uiStyles";
import { cn } from "../lib/cn";
import { fetchDevices } from "../lib/api";
import { shortId } from "../lib/format";
import {
  clearMemberState, loadMemberState, type StoredMemberState,
} from "../lib/member";
import {
  connectStoredMember, currentAdminHubUrl, persistMemberSequence, unlockWithPairingUri,
} from "../lib/memberAccess";

type Phase = "loading" | "locked" | "connecting" | "ready";

async function readFileSlice(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result));
      else reject(new Error("无法读取文件内容"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("无法读取文件内容"));
    reader.readAsArrayBuffer(blob);
  });
}

/** Read at most one MiB at a time so large files never sit whole in JS memory. */
async function* readFileChunks(file: File, sliceSize = 1 << 20): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < file.size; offset += sliceSize) {
    yield await readFileSlice(file.slice(offset, Math.min(offset + sliceSize, file.size)));
  }
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return null;
  const out = new Uint8Array(16);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function recipientLabel(device: DeviceItem): string {
  return device.name?.trim() || shortId(device.device_id);
}

/** The browser must become a group member (`platform=web`) before it can send.
 * Admin login (Bearer token) is intentionally independent from this state. */
export function SendPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [member, setMember] = useState<StoredMemberState | null>(null);
  const [session, setSession] = useState<MemberSession | null>(null);
  const [uri, setUri] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileProgress, setFileProgress] = useState<{ done: number; total: number | null } | null>(null);
  const [fileUploading, setFileUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [recipients, setRecipients] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [sasPrompt, setSasPrompt] = useState<ConfirmSasPrompt | null>(null);
  const sasAnswer = useRef<((accept: boolean) => void) | null>(null);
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
          if (!cancelled) { setError("已保存的浏览器成员暂时无法连接。"); setPhase("locked"); }
        }
      } catch (caught) {
        if (!cancelled) { setError("无法读取此浏览器保存的成员信息，请重新配对。"); setPhase("locked"); }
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
      setError("连接服务器失败，请检查网络后重试。");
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
        confirmSAS: (sas, peer) => new Promise<boolean>(resolve => {
          sasAnswer.current = resolve;
          setSasPrompt({sas, inviterName: peer.name});
        }),
      });
      if (sessionRef.current) sessionRef.current.close();
      setMember(unlocked.state);
      setSession(unlocked.session);
      setPhase("ready");
      setUri("");
      setNotice(`已配对为浏览器成员 ${shortId(Array.from(unlocked.state.identity.deviceId).map((b) => b.toString(16).padStart(2, "0")).join(""))}。`);
    } catch (caught) {
      setError("配对失败，请确认配对码有效且未过期。");
      // Pairing may have completed and stored the new identity before the
      // follow-up member connection failed. Keep the saved state visible so
      // the user can retry instead of generating a second browser identity.
      try { const saved = await loadMemberState(); if (saved) setMember(saved); } catch { /* show pairing error */ }
      setPhase("locked");
    } finally {
      setBusy(false);
    }
  }

  function answerSas(accept: boolean) {
    const resolve = sasAnswer.current;
    sasAnswer.current = null;
    setSasPrompt(null);
    resolve?.(accept);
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
      setNotice("已清除此浏览器中的成员凭据；请在可信设备上撤销该浏览器成员。");
    } catch (caught) {
      setError("无法清除浏览器成员状态，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    if (!session || !member || busy || !text.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const targets = recipientBytes();
      await (targets
        ? session.sendClipPut(text, { recipients: targets })
        : session.sendClipPut(text));
      const next = await persistMemberSequence(member, session.nextSequence);
      setMember(next);
      setText("");
      setNotice(targets ? `已发送给选中的 ${targets.length} 台设备。` : "已发送给全部可用设备。");
    } catch (caught) {
      setError("发送失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  async function handleSendFile(event: FormEvent) {
    event.preventDefault();
    if (!session || busy || !file) return;
    setBusy(true); setFileUploading(true); setError(""); setNotice(""); setFileProgress(null);
    try {
      const targets = recipientBytes();
      const result = await session.sendFileStream(readFileChunks(file), file.size, file.name, {
        mime: file.type || undefined,
        onProgress: (done, total) => setFileProgress({ done, total }),
        ...(targets ? { recipients: targets } : {}),
      });
      setNotice(`文件已发送：${result.name}（${result.size} 字节）。`);
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (caught) {
      setError("文件发送失败，请稍后重试。");
    } finally {
      setBusy(false); setFileUploading(false); setFileProgress(null);
    }
  }

  const ready = phase === "ready" && session !== null;
  const deviceIdHex = member ? Array.from(member.identity.deviceId).map((b) => b.toString(16).padStart(2, "0")).join("") : "";
  const candidateDevices = devices.filter((device) =>
    device.state === 0 && device.device_id !== deviceIdHex && hexToBytes(device.device_id) !== null);
  const selectedRecipients = candidateDevices.filter((device) => recipients.has(device.device_id));

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void fetchDevices(controller.signal)
      .then((response) => setDevices(response.devices))
      .catch(() => undefined);
    return () => controller.abort();
  }, [ready]);

  function recipientBytes(): Uint8Array[] | undefined {
    if (selectedRecipients.length === 0) return undefined;
    return selectedRecipients.map((device) => hexToBytes(device.device_id)!).filter(Boolean);
  }

  function toggleRecipient(id: string) {
    setRecipients((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function recipientSummary(): string {
    if (selectedRecipients.length === 0) return "接收成员：全部可用成员";
    return `接收成员：已选 ${selectedRecipients.length} 台设备`;
  }

  return (
    <>
      <PageHeader
        eyebrow="SEND · 发送"
        title="发送"
        description="管理员账号只能查看管理数据。请先用可信设备配对浏览器成员，再发送内容。"
        actions={<StatusBadge tone={ready ? "success" : "warning"}>{ready ? "已连接" : "未连接"}</StatusBadge>}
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
            title="用可信设备配对浏览器"
            description="在已加入设备网络的可信设备上运行 necto pair invite --sas，把命令输出的配对码粘贴到这里。浏览器会生成自己的成员身份，并取得由可信设备授予的空间密钥。"
          />
          <form onSubmit={handleUnlock} className="flex flex-col gap-3">
            <label htmlFor="pair-uri" className="text-xs font-semibold text-ink-soft">配对码</label>
            <textarea
              id="pair-uri"
              className="min-h-[110px] w-full resize-y rounded-[12px] border border-line bg-[#fffdf8] p-3 font-mono text-[11px] leading-[1.7] text-ink outline-none focus:border-pine-700"
              value={uri}
              onChange={(e) => setUri(e.target.value)}
              placeholder="粘贴配对码"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className={buttonPrimary} disabled={busy || !uri.trim()}>
                {busy ? "正在配对…" : "配对并连接"} <Icon name="lock" size={16} />
              </button>
              <span className="text-[11px] leading-[1.6] text-muted">配对通过当前服务器连接完成。请核对浏览器与可信设备显示的 6 位验证码，再继续。</span>
            </div>
          </form>
        </section>
      ) : (
        <>
          <section className={cn(panel, "mb-5")} aria-labelledby="send-ready-title">
            <PanelHeading
              title={ready ? "浏览器成员已连接" : "浏览器成员已保存，等待连接"}
              description="用于发送的成员凭据只保存在当前浏览器中；空间密钥仅在本次页面会话中使用。"
              action={<button type="button" className={buttonQuiet} onClick={() => void handleForget()} disabled={busy}>清除此浏览器的成员数据</button>}
            />
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-xs sm:grid-cols-2">
              <div><dt className="text-muted">成员 ID</dt><dd className="mt-1 break-all font-mono text-[10.5px] text-ink-soft">{deviceIdHex}</dd></div>
              <div><dt className="text-muted">服务器地址</dt><dd className="mt-1 break-all text-ink-soft">{member.hub.url}</dd></div>
              <div><dt className="text-muted">密钥版本</dt><dd className="mt-1 text-ink-soft">{session ? session.currentEpoch() : "—"}</dd></div>
              <div><dt className="text-muted">下一条消息序号</dt><dd className="mt-1 text-ink-soft">{session ? session.nextSequence : member.nextSeq}</dd></div>
            </dl>
            {phase === "connecting" && <p className="mt-4 text-xs text-muted">正在连接服务器…</p>}
            {phase === "locked" && (
              <div className="mt-4 flex items-center gap-3">
                <button type="button" className={buttonPrimary} onClick={() => void retryStored()} disabled={busy}>重试连接</button>
                <span className="text-[11px] text-muted">如果刚完成配对，可信设备可能仍在确认成员资格，请稍后重试。</span>
              </div>
            )}
          </section>

          <section className={panel} aria-labelledby="send-composer-title">
            <PanelHeading
              title="发送剪贴板"
              description="输入文本后，内容会先在浏览器中加密，再通过服务器发送给所选成员。"
              action={<span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-muted"><Icon name={ready ? "check" : "lock"} size={14} /> {ready ? "已连接" : "未连接"}</span>}
            />
            <form onSubmit={handleSend}>
              <fieldset className="mb-4 rounded-[12px] border border-line bg-[#fffdf8]/50 p-3">
                <legend className="px-1 text-[11px] font-semibold text-muted">接收成员</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={recipients.size === 0 ? buttonPrimary : buttonQuiet}
                    onClick={() => setRecipients(new Set())}
                    aria-pressed={recipients.size === 0}
                  >
                    全部可用成员
                  </button>
                  {candidateDevices.map((device) => (
                    <label
                      key={device.device_id}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-paper-raised px-3 py-1.5 text-[11px] text-ink-soft"
                    >
                      <input
                        type="checkbox"
                        aria-label={`接收成员 ${recipientLabel(device)}`}
                        checked={recipients.has(device.device_id)}
                        onChange={() => toggleRecipient(device.device_id)}
                        disabled={busy}
                      />
                      {recipientLabel(device)}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-[10.5px] leading-relaxed text-muted">
                  不选择任何成员时，将发送给全部可用成员；离线成员的消息会由服务器暂存。{selectedRecipients.length > 0 ? `当前：${recipientSummary()}` : ""}
                </p>
              </fieldset>
              <label htmlFor="send-text" className="mb-2 block text-[11px] font-semibold text-muted">文本内容</label>
              <textarea
                id="send-text"
                className="block min-h-[150px] w-full resize-y rounded-[10px] border border-line bg-[#fffdf8]/75 p-[13px] text-[13px] leading-[1.7] text-ink disabled:opacity-70"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="输入要发送的文本…"
                disabled={!ready || busy}
              />
              <div className="mt-[13px] flex flex-col items-start gap-3 text-[11px] text-muted sm:flex-row sm:items-center sm:justify-between">
                <span>{recipientSummary()}</span>
                <button type="submit" className={cn(buttonPrimary, "min-w-[152px]")} disabled={!ready || busy || !text.trim()}>
                  {busy && !fileUploading ? "发送中…" : "发送"} <Icon name="send" size={17} />
                </button>
              </div>
            </form>
            <p className="mt-4 flex items-start gap-[7px] text-[11px] leading-[1.6] text-muted">
              <Icon name="shield" size={15} className="mt-0.5 shrink-0" />
              文本只在浏览器中加密后发送；服务器只保存签名后的密文。管理员登录凭据不会用于发送内容。
            </p>
          </section>

          <section className={cn(panel, "mt-5")} aria-labelledby="send-file-title">
            <PanelHeading
              title="发送文件"
              description="文件会先在浏览器中加密并分块，再通过服务器发送给接收成员；对方确认接收后，本次发送才会完成。"
            />
            <form onSubmit={handleSendFile} className="flex flex-col gap-3">
              <label htmlFor="send-file" className="text-xs font-semibold text-ink-soft">选择文件</label>
              <input
                ref={fileInputRef}
                id="send-file"
                type="file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                disabled={!ready || busy}
                className="block w-full rounded-[10px] border border-line bg-[#fffdf8] p-2 text-xs text-ink-soft disabled:opacity-60"
              />
              <div className="flex flex-col items-start gap-3 text-[11px] text-muted sm:flex-row sm:items-center sm:justify-between">
                <span>
                  {file ? `${file.name} · ${file.size} 字节` : "尚未选择文件"}
                  {fileProgress ? (fileProgress.total === null ? ` · 已上传 ${fileProgress.done} 块` : ` · 已上传 ${fileProgress.done}/${fileProgress.total} 块`) : ""}
                </span>
                <button type="submit" className={cn(buttonPrimary, "min-w-[152px]")} disabled={!ready || busy || !file}>
                  {fileUploading ? "正在发送文件…" : "发送文件"} <Icon name="send" size={17} />
                </button>
              </div>
            </form>
            <p className="mt-4 flex items-start gap-[7px] text-[11px] leading-[1.6] text-muted">
              <Icon name="shield" size={15} className="mt-0.5 shrink-0" />
              接收文件需要至少一台已配对且在线的接收成员。发送会在对方确认完成后结束。
            </p>
          </section>

          <section className={cn(panel, "mt-5")} aria-labelledby="send-steps-title">
            <PanelHeading title="配对后的状态" description="这个浏览器现在是设备网络的成员。" />
            <ul className="m-0 list-disc pl-5 text-[11px] leading-[1.8] text-muted">
              <li>刷新页面后会用保存在此浏览器中的凭据重新连接，无需再次配对。</li>
              <li>收到新的空间密钥时，会自动更新本浏览器使用的密钥，并回报确认。</li>
              <li>如需更新密钥或移除该浏览器成员，请在可信设备上操作。</li>
            </ul>
          </section>
        </>
      )}

      <section className="relative mt-5 overflow-hidden rounded-[21px] bg-linear-to-br from-pine-900 via-[#1b4236] to-[#173a30] px-6 py-6 text-paper shadow-[0_18px_42px_rgb(13_32_26/0.15)]">
        <p className={cn(eyebrowLight, "mb-1 text-[8px]")}>仅成员可发送</p>
        <p className="max-w-[820px] text-xs leading-[1.8] text-paper/70">
          管理员登录凭据不能代替成员密钥。请先用可信设备完成配对；未配对时发送表单不可用。
        </p>
      </section>
      <ConfirmSasDialog prompt={sasPrompt} onAnswer={answerSas} />
    </>
  );
}
