import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, fetchSettings, updateSettings } from '@/lib/api';
import type { SettingsResponse } from '@/lib/types';
import { PageHeader, PanelHeading, InlineError } from '@/components';
import { buttonPrimary, fieldLabel, inputBase, inputShell, panel } from '@/styles/ui';
import { Icon } from '@/components';

interface Draft {
  ttl: string;
  max: string;
  batch: string;
}

function draftFrom(settings: SettingsResponse): Draft {
  return {
    ttl: String(settings.queue.envelope_ttl_hours),
    max: String(settings.queue.max_envelopes_per_device),
    batch: String(settings.queue.envelope_batch),
  };
}

function parseDraft(draft: Draft): SettingsResponse | null {
  const ttl = Number(draft.ttl);
  const max = Number(draft.max);
  const batch = Number(draft.batch);
  if (![ttl, max, batch].every(Number.isInteger)) return null;
  return { queue: { envelope_ttl_hours: ttl, max_envelopes_per_device: max, envelope_batch: batch } };
}

function NumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  min?: number;
  max?: number;
  onChange: (value: string) => void;
}) {
  return (
    <label htmlFor={id} className="block border-b border-line/60 py-4 first:pt-0 last:border-b-0 last:pb-0">
      <span className={fieldLabel}>{label}</span>
      <span className="mt-1 block text-caption leading-relaxed text-muted">{hint}</span>
      <span className={`${inputShell} mt-2.5 max-w-[220px]`}>
        <input
          id={id}
          type="number"
          aria-label={label}
          min={min}
          max={max}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={inputBase}
        />
      </span>
    </label>
  );
}

export function SettingsPage() {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal)
      .then((value) => {
        setSettings(value);
        setDraft(draftFrom(value));
        setError(null);
      })
      .catch((caught) => {
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        setError(
          caught instanceof ApiError ? caught.message : caught instanceof Error ? caught.message : '无法加载设置。',
        );
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving || !settings) return;
    const next = parseDraft(draft);
    if (!next) {
      setError('请输入整数。');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await updateSettings(next);
      setSettings(saved);
      setDraft(draftFrom(saved));
      setNotice('设置已保存并立即生效。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存设置失败。');
    } finally {
      setSaving(false);
    }
  }

  const dirty =
    !!draft &&
    !!settings &&
    (draft.ttl !== String(settings.queue.envelope_ttl_hours) ||
      draft.max !== String(settings.queue.max_envelopes_per_device) ||
      draft.batch !== String(settings.queue.envelope_batch));

  return (
    <>
      <PageHeader
        eyebrow="SETTINGS · 服务器设置"
        title="离线队列与补同步"
        description="控制服务器为离线设备保留多少消息，以及重连后一次推送多少。修改会写入 necto.toml 并立即对新消息生效。"
      />

      {error && (
        <div className="mb-4">
          <InlineError message={error} />
        </div>
      )}
      {notice && (
        <div
          className="mb-4 rounded-[13px] border border-moss/20 bg-moss-soft px-4 py-3 text-xs text-[#376149]"
          role="status"
        >
          {notice}
        </div>
      )}

      {loading && !draft ? (
        <section className={panel}>正在加载设置…</section>
      ) : draft ? (
        <form onSubmit={(event) => void save(event)}>
          <section className={panel}>
            <PanelHeading
              title="保留与投递上限"
              description="QUEUE · 离线队列 —— 控制服务器为每台设备保留多少未投递消息，以及重连补送时同时发出多少条。"
            />
            <div className="mt-2">
              <NumberField
                id="envelope-ttl-hours"
                label="离线消息保留时间（小时）"
                hint="超过该时间的未投递消息会过期，不再在设备上线时补送。默认 168 小时（7 天）。"
                value={draft.ttl}
                min={1}
                max={8760}
                onChange={(value) => setDraft((current) => (current ? { ...current, ttl: value } : current))}
              />
              <NumberField
                id="max-envelopes-per-device"
                label="每台设备最多保留未投递消息数"
                hint="超出后丢弃最旧的待投递消息，避免长期离线把整个队列一次性拖回来。0 表示不限制。降低上限会立即清理超出部分。"
                value={draft.max}
                min={0}
                onChange={(value) => setDraft((current) => (current ? { ...current, max: value } : current))}
              />
              <NumberField
                id="envelope-batch"
                label="单次投递窗口（条）"
                hint="每台在线设备同时最多有多少条消息等待 DeliveredAck。越小越平滑，越大吞吐越高。范围 1–256。"
                value={draft.batch}
                min={1}
                max={256}
                onChange={(value) => setDraft((current) => (current ? { ...current, batch: value } : current))}
              />
            </div>
          </section>

          <div className="mt-5 flex items-center justify-end gap-3 border-t border-line/70 pt-5">
            <span className="mr-auto text-caption text-faint">{dirty ? '有未保存的更改' : '设置已保存'}</span>
            <button
              type="button"
              className="inline-flex min-h-10 items-center justify-center rounded-full border border-line px-4 py-2 text-body font-semibold text-ink-soft disabled:opacity-50"
              disabled={!dirty || saving}
              onClick={() => settings && setDraft(draftFrom(settings))}
            >
              重置
            </button>
            <button type="submit" className={buttonPrimary} disabled={!dirty || saving}>
              <Icon name={saving ? 'spinner' : 'check'} size={15} className={saving ? 'animate-spin' : ''} />
              {saving ? '正在保存…' : '保存设置'}
            </button>
          </div>
        </form>
      ) : (
        <section className={panel}>未能加载设置。</section>
      )}
    </>
  );
}
