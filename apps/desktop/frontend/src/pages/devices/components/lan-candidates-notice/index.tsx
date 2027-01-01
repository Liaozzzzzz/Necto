import { cn } from '@/lib/cn';
import { shortDeviceId } from '@/lib/format';
import { Icon } from '@/components/icon';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface LanCandidatesNoticeProps {
  candidates?: string[];
  className?: string;
}

/**
 * A pairing-page hint showing that LAN discovery is active. It intentionally
 * shows only device-id hints, never clipboard content or secrets; the actual
 * address stays inside the Go runtime until a pairing code is submitted.
 */
export function LanCandidatesNotice({ candidates = [], className }: LanCandidatesNoticeProps) {
  const { t } = useTranslation();
  const list = candidates ?? [];
  const count = list.length;
  const shown = list.slice(0, 3);
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-start gap-3 rounded-2xl border px-4 py-3 text-caption leading-relaxed',
        count > 0 ? 'border-moss/25 bg-moss-soft/45' : 'border-line bg-paper-deep/35',
        className,
      )}
    >
      <span
        className={cn(
          'mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-paper',
          count > 0 ? 'text-moss' : 'text-muted',
        )}
      >
        <Icon name="devices" size={16} />
      </span>
      <div className="min-w-0 flex-1">
        {count > 0 ? (
          <>
            <p className="font-semibold text-ink-soft">
              {t('components:lan-candidates-notice.found-on-your-lan')} {count}{' '}
              {t('components:lan-candidates-notice.necto-devices')}
            </p>
            <p className="mt-0.5 text-muted">
              {t('components:lan-candidates-notice.paste-a-pairing-code-generated-on-one-of-these-devices-to-pair-d')}
            </p>
            <ul
              className="mt-2 flex flex-wrap gap-1.5"
              aria-label={t('components:lan-candidates-notice.discovered-lan-devices')}
            >
              {shown.map((deviceID) => (
                <li
                  key={deviceID}
                  title={deviceID}
                  className="rounded-full border border-moss/20 bg-paper/80 px-2 py-0.5 font-mono text-caption text-muted"
                >
                  {shortDeviceId(deviceID)}
                </li>
              ))}
              {count > shown.length && (
                <li className="px-1 py-0.5 text-caption text-faint">
                  {t('components:lan-candidates-notice.and')} {count - shown.length} {t('common:unit-devices')}
                </li>
              )}
            </ul>
          </>
        ) : (
          <>
            <p className="font-semibold text-ink-soft">
              {t('components:lan-candidates-notice.looking-for-necto-devices-on-the-lan')}
            </p>
            <p className="mt-0.5 text-muted">
              {t('components:lan-candidates-notice.make-sure-the-paired-device-is-on-the-same-wi-fi-as-this-compute')}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
