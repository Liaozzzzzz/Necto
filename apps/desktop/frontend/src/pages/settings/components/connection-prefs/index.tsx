import { useEffect, useState } from 'react';
import { desktop, errorText, hasDesktopBridge } from '@/lib/bridge';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DesktopLanSettings, DesktopStatus } from '@/lib/types';
import { buttonSecondary, eyebrow, panel } from '@/lib/ui';
import { FormRow } from '@/pages/settings/components/form-row';
import { Select } from '@/components/select';
import { Switch } from '@/components/switch';

import '@/i18n';
import { useTranslation } from 'react-i18next';

const RECONNECT_PAUSE_OPTIONS = [
  { value: 5, label: 'pages-devices:connection-prefs.n-5-minutes' },
  { value: 15, label: 'pages-devices:connection-prefs.n-15-minutes' },
  { value: 30, label: 'pages-devices:connection-prefs.n-30-minutes' },
  { value: 60, label: 'pages-devices:connection-prefs.n-1-hour' },
  { value: 240, label: 'pages-devices:connection-prefs.n-4-hours' },
  { value: 1440, label: 'pages-devices:connection-prefs.n-24-hours' },
];

export interface ConnectionPrefsProps {
  status: DesktopStatus;
  onPauseReconnect?: (minutes: number) => Promise<DesktopStatus>;
  onResumeReconnect?: () => Promise<DesktopStatus>;
}

/** 连接偏好：局域网直连开关与离线重连控制。展示于「设置 → 网络与重连」页签。 */
export function ConnectionPrefs({ status, onPauseReconnect, onResumeReconnect }: ConnectionPrefsProps) {
  const { t } = useTranslation();
  const [lanSettings, setLanSettings] = useState<DesktopLanSettings | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [lanError, setLanError] = useState('');
  const [reconnectBusy, setReconnectBusy] = useState(false);
  const [reconnectError, setReconnectError] = useState('');
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasDesktopBridge()) return;
    let cancelled = false;
    try {
      void desktop
        .getLanSettings()
        .then((next) => {
          if (!cancelled) setLanSettings(next);
        })
        .catch((caught) => {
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
    setLanError('');
    try {
      setLanSettings(await desktop.updateLanSettings({ enabled, network_ids: networkIDs }));
    } catch (caught) {
      setLanError(errorText(caught));
    } finally {
      setLanBusy(false);
    }
  }

  const reconnectPausedUntil = status.reconnect_paused_until_ms ?? 0;
  const reconnectPaused = reconnectPausedUntil > clockMs;

  useEffect(() => {
    if (reconnectPausedUntil <= clockMs) return;
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [reconnectPausedUntil, clockMs]);

  async function pauseReconnect() {
    if (reconnectBusy || !onPauseReconnect) return;
    setReconnectBusy(true);
    setReconnectError('');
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
    setReconnectError('');
    try {
      await onResumeReconnect();
    } catch (caught) {
      setReconnectError(errorText(caught));
    } finally {
      setReconnectBusy(false);
    }
  }

  return (
    <section className={cn(panel, 'p-6')} aria-labelledby="connection-prefs-title">
      <p className={eyebrow}>{t('pages-devices:connection-prefs.connection-preferences-2')}</p>
      <h2
        id="connection-prefs-title"
        className="mt-1.5 font-display text-heading font-semibold tracking-[-0.025em] text-ink"
      >
        {t('pages-devices:connection-prefs.connection-preferences')}
      </h2>
      <p className="mt-2 max-w-[720px] text-caption leading-relaxed text-muted">
        {t('pages-devices:connection-prefs.lan-direct-and-offline-reconnect-preferences-local-use-doesnt-de')}
      </p>

      <div className="mt-4 border-t border-line/60 pt-4">
        <h3 className="text-body font-semibold text-ink-soft">{t('common:lan-direct')}</h3>
        <p className="mt-1 text-caption leading-relaxed text-muted">
          {t('pages-devices:connection-prefs.when-on-necto-listens-broadcasts-and-accepts-direct-connections')}
        </p>
        {lanError && (
          <div
            className="mt-3 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-caption text-danger"
            role="alert"
          >
            {lanError}
          </div>
        )}
        {!lanSettings ? (
          <p className="mt-4 text-caption text-muted">{t('pages-devices:connection-prefs.reading-lan-settings')}</p>
        ) : (
          <>
            <div className="mt-3">
              <FormRow
                title={t('common:lan-direct')}
                description={t(
                  'pages-devices:connection-prefs.turning-this-off-immediately-stops-discovery-broadcasts-closes-c',
                )}
              >
                <Switch
                  label={t('pages-devices:connection-prefs.enable-lan-direct')}
                  checked={lanSettings.enabled}
                  onChange={(enabled) => {
                    const ids = lanSettings.networks.filter((item) => item.selected).map((item) => item.id);
                    void applyLanSettings(enabled, ids);
                  }}
                />
              </FormRow>
            </div>
            <div className="mt-3 max-h-[300px] overflow-y-auto rounded-[12px] border border-line [&>label:first-of-type]:border-t-0">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-paper-deep px-3.5 py-2">
                <p className="text-caption font-semibold text-ink-soft">
                  {t('pages-devices:connection-prefs.allowed-networks')}
                </p>
                <p className="text-caption text-faint">
                  {lanSettings.port > 0
                    ? t('pages-devices:connection-prefs.udp-port', { 0: lanSettings.port })
                    : t('pages-devices:connection-prefs.not-listening')}
                </p>
              </div>
              {lanSettings.networks.map((item) => {
                const ids = lanSettings.networks
                  .filter((candidate) => candidate.selected)
                  .map((candidate) => candidate.id);
                const nextIds = item.selected ? ids.filter((id) => id !== item.id) : [...ids, item.id];
                return (
                  <label
                    key={item.id}
                    className={cn(
                      'flex cursor-pointer items-start gap-3 border-t border-line/60 px-3.5 py-3',
                      !item.up && 'opacity-55',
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
                      aria-label={t('pages-devices:connection-prefs.allow-direct-lan-connections-on-network', {
                        0: item.name,
                      })}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-body font-semibold text-ink-soft">
                          {item.kind} · {item.name}
                        </span>
                        <span className="rounded-full bg-paper-deep px-2 py-0.5 text-caption text-muted">
                          {item.up ? t('common:connected') : t('pages-devices:connection-prefs.waiting-for-network')}
                        </span>
                      </span>
                      <span className="mt-1 block font-mono text-caption leading-relaxed text-muted">
                        {item.addresses.length === 0
                          ? t('pages-devices:connection-prefs.no-address-yet')
                          : item.addresses
                              .map((address) => {
                                const host = address.includes(':') ? `[${address}]` : address;
                                return item.selected && lanSettings.enabled && lanSettings.port > 0
                                  ? `${host}:${lanSettings.port}`
                                  : address;
                              })
                              .join(' / ')}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="mt-3 text-caption leading-relaxed text-faint">
              {t('pages-devices:connection-prefs.the-port-is-the-actual-quic-udp-port-being-listened-on-listening')}
            </p>
          </>
        )}
      </div>

      {onPauseReconnect && onResumeReconnect && (
        <div className="mt-5 border-t border-line/60 pt-4">
          <h3 className="text-body font-semibold text-ink-soft">
            {t('pages-devices:connection-prefs.offline-reconnect')}
          </h3>
          <p className="mt-1 text-caption leading-relaxed text-muted">
            {t('pages-devices:connection-prefs.after-a-disconnect-the-auto-reconnect-interval-starts-at-2-secon')}
          </p>
          {reconnectPaused ? (
            <div className="mt-4 rounded-xl border border-moss/20 bg-moss-soft/45 px-3.5 py-3 text-caption">
              <p className="font-medium text-ink-soft">
                {t('pages-devices:connection-prefs.automatic-reconnect-paused')}
              </p>
              <p className="mt-1 text-muted">
                {t('pages-devices:connection-prefs.to')} {formatDateTime(reconnectPausedUntil)}
                {t('pages-devices:connection-prefs.lan-direct-connections-are-unaffected')}
              </p>
              <button
                type="button"
                className={cn(buttonSecondary, 'mt-3')}
                disabled={reconnectBusy}
                onClick={() => void resumeReconnect()}
              >
                {reconnectBusy
                  ? t('pages-devices:connection-prefs.resuming')
                  : t('pages-devices:connection-prefs.resume-auto-reconnect')}
              </button>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Select
                label={t('pages-devices:connection-prefs.auto-reconnect-pause-duration')}
                value={pauseMinutes}
                options={RECONNECT_PAUSE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
                onChange={setPauseMinutes}
                className="w-[150px]"
              />
              <button
                type="button"
                className={buttonSecondary}
                disabled={reconnectBusy}
                onClick={() => void pauseReconnect()}
              >
                {reconnectBusy
                  ? t('pages-devices:connection-prefs.pausing')
                  : t('pages-devices:connection-prefs.pause-auto-reconnect')}
              </button>
            </div>
          )}
          {reconnectError && (
            <p role="alert" className="mt-2 text-caption text-danger">
              {reconnectError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
