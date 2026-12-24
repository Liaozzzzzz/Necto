import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { desktop, errorText, hasDesktopBridge } from "../lib/bridge";
import { formatDateTime } from "../lib/format";
import type { DesktopLanSettings, DesktopSettings, DesktopStatus, SettingsUpdate } from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { NumberInput } from "../components/NumberInput";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";

interface SettingsPageProps {
  settings: DesktopSettings;
  trayAvailable?: boolean;
  onSave: (input: SettingsUpdate) => Promise<DesktopSettings>;
  onChooseDirectory?: () => Promise<string>;
  status?: DesktopStatus;
  onPauseReconnect?: (minutes: number) => Promise<DesktopStatus>;
  onResumeReconnect?: () => Promise<DesktopStatus>;
}

interface SettingsDraft {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
  auto_apply_max_age_minutes: number;
  max_concurrent_incoming: number;
  catch_up_enabled: boolean;
}

const POLL_OPTIONS = [300, 500, 750, 1000, 1500, 2000];
const RECONNECT_PAUSE_OPTIONS = [
  { value: 5, label: "5 分钟" },
  { value: 15, label: "15 分钟" },
  { value: 30, label: "30 分钟" },
  { value: 60, label: "1 小时" },
  { value: 240, label: "4 小时" },
  { value: 1440, label: "24 小时" },
];

function draftFrom(settings: DesktopSettings): SettingsDraft {
  return {
    device_name: settings.device_name,
    clipboard_enabled: settings.clipboard_enabled,
    poll_interval_ms: settings.poll_interval_ms,
    autostart_enabled: settings.autostart_enabled,
    download_dir: settings.download_dir,
    auto_apply_max_age_minutes: settings.auto_apply_max_age_minutes,
    max_concurrent_incoming: settings.max_concurrent_incoming,
    catch_up_enabled: settings.catch_up_enabled ?? true,
  };
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line/60 py-4 first:pt-1 last:border-b-0 last:pb-1">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink-soft">{title}</p>
        <p className="mt-1 max-w-[520px] text-[11.5px] leading-relaxed text-muted">{description}</p>
      </div>
      <div className="shrink-0 pt-0.5">{children}</div>
    </div>
  );
}

function ReadonlyPath({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-line/60 py-3 first:pt-0 last:border-b-0 last:pb-0">
      <dt className="text-[10.5px] text-faint">{label}</dt>
      <dd className="mt-1 break-all font-mono text-[11px] leading-relaxed text-ink-soft">{value}</dd>
    </div>
  );
}

export function SettingsPage({
  settings,
  trayAvailable = true,
  onSave,
  onChooseDirectory,
  status,
  onPauseReconnect,
  onResumeReconnect,
}: SettingsPageProps) {
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFrom(settings));
  const [saving, setSaving] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [formError, setFormError] = useState("");
  const [reconnectBusy, setReconnectBusy] = useState(false);
  const [reconnectError, setReconnectError] = useState("");
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    setDraft(draftFrom(settings));
    setFormError("");
  }, [settings]);

  const [lanSettings, setLanSettings] = useState<DesktopLanSettings | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanError, setLanError] = useState("");

  useEffect(() => {
    if (!hasDesktopBridge()) return;
    let cancelled = false;
    try {
      void desktop.getLanSettings().then((next) => {
        if (!cancelled) setLanSettings(next);
      }).catch((caught) => {
        if (!cancelled) setLanError(errorText(caught));
      });
    } catch {
      // Older desktop builds do not expose the LAN settings bridge.
    }
    return () => {
      cancelled = true;
    };
  }, []);

  async function applyLanSettings(enabled: boolean, networkIDs: string[]) {
    if (lanBusy) return;
    setLanBusy(true);
    setLanError("");
    try {
      setLanSettings(await desktop.updateLanSettings({ enabled, network_ids: networkIDs }));
    } catch (caught) {
      setLanError(errorText(caught));
    } finally {
      setLanBusy(false);
    }
  }

  const dirty =
    draft.device_name !== settings.device_name ||
    draft.clipboard_enabled !== settings.clipboard_enabled ||
    draft.poll_interval_ms !== settings.poll_interval_ms ||
    draft.autostart_enabled !== settings.autostart_enabled ||
    draft.download_dir !== settings.download_dir ||
    draft.auto_apply_max_age_minutes !== settings.auto_apply_max_age_minutes ||
    draft.max_concurrent_incoming !== settings.max_concurrent_incoming ||
    draft.catch_up_enabled !== (settings.catch_up_enabled ?? true);

  function reset() {
    setDraft(draftFrom(settings));
    setFormError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setFormError("");
    try {
      await onSave({
        device_name: draft.device_name,
        clipboard_enabled: draft.clipboard_enabled,
        poll_interval_ms: draft.poll_interval_ms,
        autostart_enabled: draft.autostart_enabled,
        download_dir: draft.download_dir,
        auto_apply_max_age_minutes: draft.auto_apply_max_age_minutes,
        max_concurrent_incoming: draft.max_concurrent_incoming,
        catch_up_enabled: draft.catch_up_enabled,
      });
    } catch (caught) {
      setFormError(errorText(caught));
    } finally {
      setSaving(false);
    }
  }

  const pollOptions = POLL_OPTIONS.includes(settings.poll_interval_ms)
    ? POLL_OPTIONS
    : [...POLL_OPTIONS, settings.poll_interval_ms].sort((a, b) => a - b);

  async function chooseDirectory() {
    if (!onChooseDirectory || choosingDirectory) return;
    setChoosingDirectory(true);
    setFormError("");
    try {
      const selected = await onChooseDirectory();
      if (selected) {
        setDraft((current) => ({ ...current, download_dir: selected }));
      }
    } catch (caught) {
      setFormError(errorText(caught));
    } finally {
      setChoosingDirectory(false);
    }
  }

  const reconnectPausedUntil = status?.reconnect_paused_until_ms ?? 0;
  const reconnectPaused = reconnectPausedUntil > clockMs;

  useEffect(() => {
    if (reconnectPausedUntil <= clockMs) return;
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [reconnectPausedUntil, clockMs]);

  async function pauseReconnect() {
    if (reconnectBusy || !onPauseReconnect) return;
    setReconnectBusy(true);
    setReconnectError("");
    try {
      await onPauseReconnect(pauseMinutes);
    } catch (caught) {
      setReconnectError(errorText(caught));
    } finally {
      setReconnectBusy(false);
    }
  }

  async function resumeReconnect() {
    if (reconnectBusy || !onResumeReconnect) return;
    setReconnectBusy(true);
    setReconnectError("");
    try {
      await onResumeReconnect();
    } catch (caught) {
      setReconnectError(errorText(caught));
    } finally {
      setReconnectBusy(false);
    }
  }

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="SETTINGS · 设置"
        title="设置"
        description="管理剪贴板监听、启动方式、文件保存位置和本机存储。更改保存后立即生效。"
        actions={
          dirty ? (
            <>
              <button type="button" className={buttonSecondary} disabled={saving} onClick={reset}>
                重置
              </button>
              <button
                type="submit"
                form="settings-form"
                className={buttonPrimary}
                disabled={saving}
              >
                <Icon name={saving ? "spinner" : "check"} size={15} className={saving ? "animate-spin" : ""} />
                {saving ? "正在保存…" : "保存更改"}
              </button>
            </>
          ) : undefined
        }
      />

      {formError && (
        <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-danger/15 bg-danger-soft px-4 py-3 text-[12px] text-danger" role="alert">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      <form id="settings-form" onSubmit={(event) => void save(event)}>
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)]">
          <div className="space-y-5">
            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>PROFILE · 本机</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">这台设备</h2>
              <label className="mt-5 block">
                <span className="mb-1.5 block text-[11.5px] font-medium text-muted">设备名称</span>
                <input
                  type="text"
                  aria-label="设备名称"
                  value={draft.device_name}
                  maxLength={120}
                  onChange={(event) => setDraft((current) => ({ ...current, device_name: event.target.value }))}
                  className={inputClass}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="例如：书房电脑"
                />
                <span className="mt-1.5 block text-[10.5px] text-faint">
                  仅作为显示名称，不参与身份或安全判定。
                </span>
              </label>
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>LISTEN · 监听</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">剪贴板监听</h2>
              <div className="mt-4">
                <SettingRow
                  title="自动监听系统剪贴板"
                  description="开启后，新复制的文本会自动进入本机历史。系统标记为敏感的内容仍会被跳过。"
                >
                  <Switch
                    label="自动监听系统剪贴板"
                    checked={draft.clipboard_enabled}
                    onChange={(value) => setDraft((current) => ({ ...current, clipboard_enabled: value }))}
                  />
                </SettingRow>
                <SettingRow
                  title="检查间隔"
                  description="Necto 检查剪贴板变化的间隔。间隔越短响应越快，耗电也越多（300–2000 毫秒）。"
                >
                  <Select
                    label="剪贴板检查间隔"
                    value={draft.poll_interval_ms}
                    options={pollOptions.map((value) => ({ value, label: `${value} 毫秒` }))}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, poll_interval_ms: value }))
                    }
                    className="w-[150px]"
                  />
                </SettingRow>
                <SettingRow
                  title="补同步只自动应用最近的剪贴板"
                  description="设备重连补收消息时，早于这个时间的剪贴板内容仍会进入历史，但不会自动覆盖当前剪贴板。填 0 表示不限制（总是自动应用）。"
                >
                  <div className="flex items-center gap-2">
                    <NumberInput
                      label="剪贴板自动应用最近分钟数"
                      value={draft.auto_apply_max_age_minutes}
                      min={0}
                      max={10080}
                      onChange={(value) =>
                        setDraft((current) => ({ ...current, auto_apply_max_age_minutes: value }))
                      }
                    />
                    <span className="text-[11px] text-muted">分钟</span>
                  </div>
                </SettingRow>
                <SettingRow
                  title="重新连接后补齐错过的内容"
                  description="开启后，服务器或局域网重连会接收离线期间产生的剪贴板内容和文件。关闭后，这些积压会在下载正文前直接拒绝，并在发送端显示「已拒绝」。"
                >
                  <Switch
                    label="重新连接后补齐错过的内容"
                    checked={draft.catch_up_enabled}
                    onChange={(value) => setDraft((current) => ({ ...current, catch_up_enabled: value }))}
                  />
                </SettingRow>
              </div>
              <p className="mt-4 flex items-start gap-2 rounded-xl bg-pine-100/60 px-3.5 py-3 text-[11px] leading-relaxed text-pine-700">
                <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
                当前版本仅支持文本。暂停监听后不会读取新内容；已有历史和置顶条目不受影响。
              </p>
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>LAN · 局域网直连</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">局域网模式</h2>
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                开启后只在你勾选的网络中监听、广播和接受直连。未勾选的网络不会启用监听；关闭局域网后服务器路径仍然可用。
              </p>
              {lanError && (
                <div className="mt-3 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-[11px] text-danger" role="alert">
                  {lanError}
                </div>
              )}
              {!lanSettings ? (
                <p className="mt-4 text-[11px] text-muted">正在读取局域网设置…</p>
              ) : (
                <>
                  <div className="mt-4">
                    <SettingRow
                      title="局域网直连"
                      description="关闭会立即停止发现广播、关闭当前局域网会话，并停止接受新的局域网配对；不会影响服务器连接。"
                    >
                      <Switch
                        label="开启局域网直连"
                        checked={lanSettings.enabled}
                        onChange={(enabled) => {
                          const ids = lanSettings.networks.filter((item) => item.selected).map((item) => item.id);
                          void applyLanSettings(enabled, ids);
                        }}
                      />
                    </SettingRow>
                  </div>
                  <div className="mt-3 overflow-hidden rounded-xl border border-line/70">
                    <div className="flex items-center justify-between bg-paper-deep px-3.5 py-2">
                      <p className="text-[11px] font-semibold text-ink-soft">允许使用的网络</p>
                      <p className="text-[10px] text-faint">{lanSettings.port > 0 ? `UDP 端口 ${lanSettings.port}` : "当前未监听"}</p>
                    </div>
                    {lanSettings.networks.map((item) => {
                      const ids = lanSettings.networks.filter((candidate) => candidate.selected).map((candidate) => candidate.id);
                      const nextIds = item.selected ? ids.filter((id) => id !== item.id) : [...ids, item.id];
                      return (
                        <label
                          key={item.id}
                          className={cn(
                            "flex cursor-pointer items-start gap-3 border-t border-line/60 px-3.5 py-3",
                            !item.up && "opacity-55",
                          )}
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={item.selected}
                            disabled={lanBusy || !item.up}
                            onChange={() => {
                              void applyLanSettings(lanSettings.enabled && nextIds.length > 0, nextIds);
                            }}
                            aria-label={`在网络 ${item.name} 上允许局域网直连`}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="text-[12px] font-semibold text-ink-soft">{item.kind} · {item.name}</span>
                              <span className="rounded-full bg-paper-deep px-2 py-0.5 text-[9.5px] text-muted">
                                {item.up ? "已连接" : "等待该网络"}
                              </span>
                            </span>
                            <span className="mt-1 block font-mono text-[10px] leading-relaxed text-muted">
                              {item.addresses.length === 0
                                ? "尚无地址"
                                : item.addresses.map((address) => {
                                  const host = address.includes(":") ? `[${address}]` : address;
                                  return item.selected && lanSettings.enabled && lanSettings.port > 0
                                    ? `${host}:${lanSettings.port}`
                                    : address;
                                }).join(" / ")}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
                    端口是实际监听的 QUIC/UDP 端口。至少勾选一个已连接网络才会启用监听；网络恢复后可重新进入此页查看地址和端口。
                  </p>
                </>
              )}
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>SYSTEM · 系统集成</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">启动与后台</h2>
              <div className="mt-4">
                <SettingRow
                  title="登录后自动启动"
                  description={
                    settings.autostart_supported
                      ? "登录后 Necto 会自动启动并留在系统托盘，不打开主窗口。"
                      : "当前平台暂不支持在应用内设置登录后自动启动。"
                  }
                >
                  <Switch
                    label="登录后自动启动"
                    checked={draft.autostart_enabled}
                    disabled={!settings.autostart_supported}
                    onChange={(value) => setDraft((current) => ({ ...current, autostart_enabled: value }))}
                  />
                </SettingRow>
              </div>
              {trayAvailable ? (
                <p className="mt-2 text-[10.5px] leading-relaxed text-faint">
                  关闭主窗口时 Necto 会留在托盘继续监听；可在托盘菜单或这里暂停。登录后自动启动由当前用户设置，不需要管理员权限。
                </p>
              ) : (
                <p className="mt-2 rounded-xl border border-gold/20 bg-gold-soft/60 px-3 py-2.5 text-[10.5px] leading-relaxed text-ink-soft">
                  当前环境无法使用系统托盘。关闭主窗口会直接退出；登录后自动启动仍会生效。
                </p>
              )}
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>FILES · 文件接收</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
                文件保存位置
              </h2>
              <div className="mt-4">
                <SettingRow
                  title="同时接收的文件数量"
                  description="同一时间最多下载多少个文件；超过数量的文件会进入队列，等前面的文件完成后再依次接收。填 0 表示不限制。"
                >
                  <NumberInput
                    label="同时接收的文件数量"
                    value={draft.max_concurrent_incoming}
                    min={0}
                    max={32}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, max_concurrent_incoming: value }))
                    }
                  />
                </SettingRow>
              </div>
              <div className="mt-4 border-b border-line/60 pb-5">
                <label htmlFor="download-dir" className="text-[13px] font-medium text-ink-soft">
                  接收文件保存位置
                </label>
                <p className="mt-1 max-w-[620px] text-[11.5px] leading-relaxed text-muted">
                  默认使用系统的“下载”文件夹。已接收的文件不会移动；修改后，之后接收完成的文件会保存到新位置，并立即生效。
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    id="download-dir"
                    type="text"
                    aria-label="接收文件保存位置"
                    value={draft.download_dir}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, download_dir: event.target.value }))
                    }
                    className={cn(inputClass, "min-w-0 flex-1 font-mono text-[11px]")}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  {onChooseDirectory && (
                    <button
                      type="button"
                      className={buttonSecondary}
                      disabled={choosingDirectory || saving}
                      onClick={() => void chooseDirectory()}
                    >
                      <Icon
                        name={choosingDirectory ? "spinner" : "folder"}
                        size={14}
                        className={choosingDirectory ? "animate-spin" : ""}
                      />
                      {choosingDirectory ? "正在选择…" : "选择文件夹"}
                    </button>
                  )}
                </div>
                {draft.download_dir !== settings.default_download_dir && (
                  <button
                    type="button"
                    className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-muted transition hover:text-vermilion-dark"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        download_dir: settings.default_download_dir,
                      }))
                    }
                  >
                    <Icon name="refresh" size={12} />
                    恢复默认位置
                  </button>
                )}
              </div>
              <p className="mt-4 flex items-start gap-2 text-[10.5px] leading-relaxed text-faint">
                <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
                文件内容始终端到端加密传输；此位置仅决定接收文件保存在本机何处。
              </p>
            </section>
          </div>

          <aside className="space-y-5">
            {status && onPauseReconnect && onResumeReconnect && (
            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>CONNECTION · 连接</p>
              <h2 className="mt-1.5 font-display text-[22px] font-semibold tracking-[-0.03em] text-ink">离线重连</h2>
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                断线后的自动重连间隔会从 2 秒逐步增加，最长 5 分钟。服务器长期不可用时，可暂停一段时间的自动重连；同一局域网内的已配对设备仍可直连同步。
              </p>
              {reconnectPaused ? (
                <div className="mt-4 rounded-xl border border-moss/20 bg-moss-soft/45 px-3.5 py-3 text-[11.5px]">
                  <p className="font-medium text-ink-soft">已暂停自动重连</p>
                  <p className="mt-1 text-muted">至 {formatDateTime(reconnectPausedUntil)}，局域网直连不受影响。</p>
                  <button
                    type="button"
                    className={cn(buttonSecondary, "mt-3")}
                    disabled={reconnectBusy}
                    onClick={() => void resumeReconnect()}
                  >
                    {reconnectBusy ? "正在恢复…" : "恢复自动重连"}
                  </button>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Select
                    label="暂停自动重连时长"
                    value={pauseMinutes}
                    options={RECONNECT_PAUSE_OPTIONS}
                    onChange={setPauseMinutes}
                    className="w-[150px]"
                  />
                  <button
                    type="button"
                    className={buttonSecondary}
                    disabled={reconnectBusy}
                    onClick={() => void pauseReconnect()}
                  >
                    {reconnectBusy ? "正在暂停…" : "暂停自动重连"}
                  </button>
                </div>
              )}
              {reconnectError && (
                <p role="alert" className="mt-2 text-[11px] text-danger">{reconnectError}</p>
              )}
            </section>
            )}

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>FILES · 本机文件</p>
              <h2 className="mt-1.5 font-display text-[22px] font-semibold tracking-[-0.03em] text-ink">本机数据位置</h2>
              <dl className="mt-4">
                <ReadonlyPath label="配置文件" value={settings.config_path} />
                <ReadonlyPath label="数据目录" value={settings.data_dir} />
                <ReadonlyPath
                  label="服务器地址"
                  value={settings.hub_url || (settings.hub_enabled ? "未配置（仅局域网直连）" : "已禁用")}
                />
              </dl>
              <p className="mt-4 text-[10.5px] leading-relaxed text-faint">
                手动修改配置文件后需重启 Necto。此页保存只会更新设备名称、剪贴板监听、检查间隔和文件保存位置，不会覆盖其他高级配置。
              </p>
            </section>

            <section className="rounded-[22px] border border-line bg-paper-deep/45 p-6">
              <div className="flex items-center gap-2 text-muted">
                <Icon name="history" size={15} />
                <p className="text-[11px] font-semibold tracking-wide text-ink-soft">保留策略</p>
              </div>
              <dl className="mt-4 space-y-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted">未置顶内容最多保留</dt>
                  <dd className="font-medium text-ink-soft">{settings.retain_days} 天</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted">未置顶内容数量上限</dt>
                  <dd className="font-medium text-ink-soft">{settings.retain_items} 条</dd>
                </div>
              </dl>
              <p className="mt-3 text-[10.5px] leading-relaxed text-faint">
                可在配置文件中调整。置顶条目不会被这些规则自动删除。
              </p>
            </section>

            {dirty && (
              <div className="rounded-2xl border border-vermilion/18 bg-vermilion-soft/65 px-4 py-3 text-[11.5px] leading-relaxed text-vermilion-dark">
                有尚未保存的更改。保存后立即生效；设备名称更新会同时出现在总览与托盘中。
              </div>
            )}
          </aside>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2 border-t border-line/70 pt-5">
          <span className="mr-auto text-[11px] text-faint">
            {dirty ? "有未保存的更改" : "所有设置已保存"}
          </span>
          <button type="button" className={buttonSecondary} disabled={!dirty || saving} onClick={reset}>
            重置
          </button>
          <button type="submit" className={buttonPrimary} disabled={!dirty || saving}>
            <Icon name={saving ? "spinner" : "check"} size={15} className={saving ? "animate-spin" : ""} />
            {saving ? "正在保存…" : "保存更改"}
          </button>
        </div>
      </form>
    </div>
  );
}
