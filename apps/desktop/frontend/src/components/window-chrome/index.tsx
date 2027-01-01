import { useEffect, useState } from 'react';
import { desktop } from '@/lib/bridge';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from '@/components/icon';

import '@/i18n';
import { useTranslation } from 'react-i18next';

interface ChromeProps {
  platform?: string;
  trayAvailable?: boolean;
}

function usesWindowsChrome(platform?: string): boolean {
  return (
    platform?.toLowerCase() === 'windows' ||
    (!platform && typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent))
  );
}

function WindowButton({
  label,
  icon,
  danger = false,
  onClick,
}: {
  label: string;
  icon: IconName;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'no-drag grid size-9 place-items-center rounded-lg outline-none transition-colors',
        danger
          ? 'text-muted hover:bg-[#c94d3a] hover:text-white focus-visible:bg-[#c94d3a] focus-visible:text-white'
          : 'text-muted hover:bg-paper-deep hover:text-ink focus-visible:bg-paper-deep focus-visible:text-ink',
      )}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

/**
 * Windows-only window buttons that sit inside the existing desktop AppHeader.
 * There is no separate titlebar row; the surrounding header is the drag region.
 */
export function WindowControls({ platform, trayAvailable = false, className }: ChromeProps & { className?: string }) {
  const { t } = useTranslation();
  const windows = usesWindowsChrome(platform);
  const [maximised, setMaximised] = useState(false);

  useEffect(() => {
    if (!windows) return;
    let active = true;
    const sync = () => {
      void desktop.isWindowMaximised().then((value) => {
        if (active) setMaximised(value);
      });
    };
    sync();
    window.addEventListener('resize', sync);
    return () => {
      active = false;
      window.removeEventListener('resize', sync);
    };
  }, [windows]);

  if (!windows) return null;

  function toggleMaximise() {
    desktop.toggleMaximiseWindow();
  }

  return (
    <>
      <span aria-hidden="true" className="mx-1 h-6 w-px bg-line" />
      <div
        data-testid="window-controls"
        className={cn('no-drag flex items-center gap-0.5', className)}
        aria-label={t('components:window-chrome.window-controls')}
      >
        <WindowButton
          label={t('components:window-chrome.minimize-window')}
          icon="minimize"
          onClick={() => desktop.minimiseWindow()}
        />
        <WindowButton
          label={
            maximised ? t('components:window-chrome.restore-window') : t('components:window-chrome.maximize-window')
          }
          icon={maximised ? 'restore' : 'maximize'}
          onClick={toggleMaximise}
        />
        <WindowButton
          label={t('components:window-chrome.close-window')}
          icon="close"
          danger
          onClick={() => desktop.closeWindow(trayAvailable)}
        />
      </div>
    </>
  );
}

/**
 * Chrome used by full-screen recovery states where the normal AppHeader and
 * Sidebar are not rendered yet. It overlays the top edge without adding a row.
 */
export function WindowChromeOverlay({ platform, trayAvailable = false }: ChromeProps) {
  const windows = usesWindowsChrome(platform);
  return (
    <div
      data-testid="window-chrome-overlay"
      className="drag-region absolute inset-x-0 top-0 z-[150] flex h-10 items-center justify-end pr-2"
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        desktop.toggleMaximiseWindow();
      }}
    >
      {windows && <WindowControls platform={platform} trayAvailable={trayAvailable} />}
    </div>
  );
}
