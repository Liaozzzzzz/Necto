import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { errorText } from "../lib/bridge";
import type { DesktopSettings, SettingsUpdate } from "../lib/types";
import { buttonPrimary, buttonSecondary, eyebrow, inputClass, panel } from "../lib/ui";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";

interface SettingsPageProps {
  settings: DesktopSettings;
  trayAvailable?: boolean;
  onSave: (input: SettingsUpdate) => Promise<DesktopSettings>;
  onChooseDirectory?: () => Promise<string>;
}

interface SettingsDraft {
  device_name: string;
  clipboard_enabled: boolean;
  poll_interval_ms: number;
  autostart_enabled: boolean;
  download_dir: string;
}

const POLL_OPTIONS = [300, 500, 750, 1000, 1500, 2000];

function draftFrom(settings: DesktopSettings): SettingsDraft {
  return {
    device_name: settings.device_name,
    clipboard_enabled: settings.clipboard_enabled,
    poll_interval_ms: settings.poll_interval_ms,
    autostart_enabled: settings.autostart_enabled,
    download_dir: settings.download_dir,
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
}: SettingsPageProps) {
  const [draft, setDraft] = useState<SettingsDraft>(() => draftFrom(settings));
  const [saving, setSaving] = useState(false);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [formError, setFormError] = useState("");

  useEffect(() => {
    setDraft(draftFrom(settings));
    setFormError("");
  }, [settings]);

  const dirty =
    draft.device_name !== settings.device_name ||
    draft.clipboard_enabled !== settings.clipboard_enabled ||
    draft.poll_interval_ms !== settings.poll_interval_ms ||
    draft.autostart_enabled !== settings.autostart_enabled ||
    draft.download_dir !== settings.download_dir;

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

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="SETTINGS · 设置"
        title={
          <>
            让 Necto <em className="not-italic text-vermilion">按你的方式听。</em>
          </>
        }
        description="这些设置直接写入本机的 necto.toml，并立即生效。保存时会保留注释和其他配置键。"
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
              <p className={eyebrow}>PROFILE · 身份</p>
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
              <p className={eyebrow}>CAPTURE · 监听</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">剪贴板捕获</h2>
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
                  title="轮询间隔"
                  description="Necto 读取剪贴板变更的频率。更短更及时，更长更省电；仅支持 300–2000 毫秒。"
                >
                  <Select
                    label="剪贴板轮询间隔"
                    value={draft.poll_interval_ms}
                    options={pollOptions.map((value) => ({ value, label: `${value} 毫秒` }))}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, poll_interval_ms: value }))
                    }
                    className="w-[150px]"
                  />
                </SettingRow>
              </div>
              <p className="mt-4 flex items-start gap-2 rounded-xl bg-pine-100/60 px-3.5 py-3 text-[11px] leading-relaxed text-pine-700">
                <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
                当前版本只采集文本。全局暂停后不会读取新内容，已有历史和置顶条目不受影响。
              </p>
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>SYSTEM · 系统集成</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">开机与后台</h2>
              <div className="mt-4">
                <SettingRow
                  title="登录后自动启动"
                  description={
                    settings.autostart_supported
                      ? "以 --autostart 启动并直接留在系统托盘，不弹出主窗口。"
                      : "当前平台暂不支持在应用内设置开机自启动。"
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
                  关闭主窗口时 Necto 会留在托盘继续监听；可在托盘菜单或这里暂停。开机自启由当前用户级启动项实现，不需要管理员权限。
                </p>
              ) : (
                <p className="mt-2 rounded-xl border border-gold/20 bg-gold-soft/60 px-3 py-2.5 text-[10.5px] leading-relaxed text-ink-soft">
                  当前运行环境未启用系统托盘（使用了 --no-tray，或系统拒绝了托盘注册）。关闭主窗口会直接退出；开机自启仍会在登录后启动应用。
                </p>
              )}
            </section>

            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>FILES · 文件接收</p>
              <h2 className="mt-1.5 font-display text-[23px] font-semibold tracking-[-0.03em] text-ink">
                下载到哪里
              </h2>
              <div className="mt-4 border-b border-line/60 pb-5">
                <label htmlFor="download-dir" className="text-[13px] font-medium text-ink-soft">
                  接收文件保存目录
                </label>
                <p className="mt-1 max-w-[620px] text-[11.5px] leading-relaxed text-muted">
                  默认使用系统的“下载”目录。已接收的文件不会移动；修改后，新完成的文件会直接保存到新目录，并立即生效。
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    id="download-dir"
                    type="text"
                    aria-label="下载目录"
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
                    恢复系统默认目录
                  </button>
                )}
              </div>
              <p className="mt-4 flex items-start gap-2 text-[10.5px] leading-relaxed text-faint">
                <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
                文件内容始终端到端加密传输，目录只决定在本机落盘的位置。
              </p>
            </section>
          </div>

          <aside className="space-y-5">
            <section className={cn(panel, "p-6")}>
              <p className={eyebrow}>FILES · 本机文件</p>
              <h2 className="mt-1.5 font-display text-[22px] font-semibold tracking-[-0.03em] text-ink">数据放在哪里</h2>
              <dl className="mt-4">
                <ReadonlyPath label="配置文件" value={settings.config_path} />
                <ReadonlyPath label="数据目录" value={settings.data_dir} />
                <ReadonlyPath
                  label="Hub"
                  value={settings.hub_url || (settings.hub_enabled ? "未配置（仅局域网直连）" : "已禁用")}
                />
              </dl>
              <p className="mt-4 text-[10.5px] leading-relaxed text-faint">
                手动编辑 necto.toml 后重启应用即可生效。从设置页保存只会更新设备名称、监听开关、轮询间隔和下载目录，不会覆盖你的其他配置。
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
                可在 necto.toml 的 [retention] 中调整。置顶条目不会被这些规则自动删除。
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
