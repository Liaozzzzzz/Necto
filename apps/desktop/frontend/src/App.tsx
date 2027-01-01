import { useEffect, useRef, useState } from 'react';
import '@/i18n';
import { useTranslation } from 'react-i18next';
import { desktop } from '@/lib/bridge';
import { THEMES, usePreferences } from '@/preferences';
import { LOCALES } from '@/i18n';
import type { PageKey } from '@/lib/types';
import { buttonPrimary, buttonSecondary } from '@/lib/ui';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/icon';
import { Notification } from '@/components/notification';
import { CommandPalette, type PaletteCommand } from '@/components/command-palette';
import { Sidebar } from '@/components/sidebar';
import { Message } from '@/components/message';
import { AppHeader } from '@/components/app-header';
import { WindowChromeOverlay } from '@/components/window-chrome';
import { useNotifications } from '@/hooks/useNotifications';
import { useActiveTransfers } from '@/hooks/useActiveTransfers';
import { useStatus } from '@/hooks/useStatus';
import { useToasts } from '@/hooks/useToasts';
import { PairingPromptsProvider } from '@/pairing-context';
import { ContentPage, type ContentCommandKind } from '@/pages/content';
import { ProgressDock } from '@/components/progress-dock';
import { DevicesPage } from '@/pages/devices';
import { FoldersPage } from '@/pages/folders';
import { OverviewPage } from '@/pages/overview';
import { SettingsPage } from '@/pages/settings';

function FullScreenState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: { label: string; onClick: () => void };
}) {
  return (
    <div className="grid h-full place-items-center bg-paper px-8">
      <div className="w-full max-w-[440px] rounded-[16px] border border-line bg-paper-raised p-7 text-center shadow-card">
        <span className="mx-auto grid size-12 place-items-center rounded-[12px] bg-vermilion-soft text-vermilion-dark">
          <Icon name="alert" size={22} />
        </span>
        <h1 className="mt-5 font-display text-display font-semibold tracking-[-0.03em] text-ink">{title}</h1>
        <p className="mt-2 text-body leading-relaxed text-muted">{description}</p>
        <button type="button" className={cn(buttonPrimary, 'mt-6')} onClick={action.onClick}>
          {action.label}
        </button>
      </div>
    </div>
  );
}

/**
 * App shell: hook composition, page routing, full-screen error/loading
 * states, and the global Message / notification card. Everything else lives
 * in hooks, AppHeader/Sidebar and the six pages.
 */
export default function App() {
  // react-i18next subscribes the shell to languageChanged events; the
  // preference context keeps theme + locale state in sync with storage.
  const { t } = useTranslation();
  const { preferences, setTheme, setLocale } = usePreferences();
  const [page, setPage] = useState<PageKey>('overview');
  const [sendDraft, setSendDraft] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Global back-to-top affordance: appears once the page body is scrolled.
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [contentCommand, setContentCommand] = useState<{ kind: ContentCommandKind; token: number } | null>(null);
  // Deep link from overview/notification: open one clipboard record in the
  // content page. The token makes repeated opens of the same id re-fire.
  const [clipFocus, setClipFocus] = useState<{ id: string; token: number } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  const { toast, showToast, hideToast } = useToasts();
  const {
    status,
    settings,
    recent,
    setRecent,
    localReady,
    bridgeMissing,
    loading,
    refreshing,
    fatalError,
    globalError,
    setGlobalError,
    pauseBusy,
    refreshNonce,
    refreshStatusOnly,
    refreshRecentOnly,
    handleRefresh,
    retryBridge,
    togglePause,
    pauseFor,
    pauseReconnect,
    resumeReconnect,
    saveSettings,
  } = useStatus({ showToast });

  const notifications = useNotifications({ bridgeMissing, localReady, showToast });
  const activeTransfers = useActiveTransfers(Boolean(status && settings));

  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
    setShowScrollTop(false);
  }, [page]);

  function openEvent(id: string) {
    setPage('content');
    setClipFocus((current) => ({ id, token: (current?.token ?? 0) + 1 }));
  }

  // ⌘K / Ctrl+K opens (and closes) the command palette from anywhere.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((current) => !current);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function goTo(next: PageKey) {
    setPage(next);
    setPaletteOpen(false);
  }

  function runContentCommand(kind: ContentCommandKind) {
    setContentCommand((current) => ({ kind, token: (current?.token ?? 0) + 1 }));
    setPage('content');
    setPaletteOpen(false);
  }

  if (bridgeMissing) {
    return (
      <div className="relative z-10 h-full min-h-0">
        <WindowChromeOverlay />
        <FullScreenState
          title={t('app:open-in-the-desktop-app')}
          description={t('app:open-this-in-the-necto-desktop-app-the-browser-cannot-access-you')}
          action={{ label: t('app:check-again'), onClick: retryBridge }}
        />
      </div>
    );
  }

  if (!loading && !status && fatalError) {
    return (
      <div className="relative z-10 h-full min-h-0">
        <WindowChromeOverlay />
        <FullScreenState
          title={t('app:cant-connect-to-the-local-service')}
          description={fatalError}
          action={{ label: t('app:try-again'), onClick: handleRefresh }}
        />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="relative z-10 grid h-full min-h-0 place-items-center bg-paper px-8">
        <WindowChromeOverlay />
        <div className="flex flex-col items-center text-center">
          <Icon name="spinner" size={24} className="animate-spin text-vermilion" />
          <p className="mt-4 font-display text-heading font-semibold text-ink">{t('app:loading')}</p>
          <p className="mt-1 text-body text-muted">{t('app:reading-local-status')}</p>
        </div>
      </div>
    );
  }

  const contentReady = status && settings;
  let content = null;
  if (contentReady) {
    switch (page) {
      case 'overview':
        content = (
          <OverviewPage
            status={status}
            settings={settings}
            recent={recent}
            pauseBusy={pauseBusy}
            onNavigate={setPage}
            onPauseFor={(minutes) => void pauseFor(minutes)}
            onOpenEvent={openEvent}
            onCompose={() => runContentCommand('compose')}
          />
        );
        break;
      case 'content':
        content = (
          <ContentPage
            status={status}
            draft={sendDraft}
            onDraftChange={setSendDraft}
            onToast={showToast}
            recent={recent}
            setRecent={setRecent}
            bridgeMissing={bridgeMissing}
            localReady={localReady}
            refreshStatusOnly={refreshStatusOnly}
            refreshRecentOnly={refreshRecentOnly}
            setGlobalError={setGlobalError}
            refreshToken={refreshNonce}
            fileRetryCount={settings.file_retry_count}
            clipFocus={clipFocus}
            command={contentCommand}
            onCommandHandled={() => setContentCommand(null)}
          />
        );
        break;
      case 'folders':
        content = <FoldersPage onToast={showToast} />;
        break;
      case 'devices':
        content = <DevicesPage status={status} onRefreshStatus={refreshStatusOnly} onToast={showToast} />;
        break;
      default:
        content = (
          <SettingsPage
            settings={settings}
            status={status}
            onRefreshStatus={refreshStatusOnly}
            trayAvailable={status.tray_available}
            onSave={saveSettings}
            onChooseDirectory={desktop.chooseDownloadDirectory}
            onCleanupStorage={desktop.cleanupSpool}
            onPauseReconnect={pauseReconnect}
            onResumeReconnect={resumeReconnect}
          />
        );
    }
  }

  const paletteCommands: PaletteCommand[] = [
    {
      id: 'nav-overview',
      group: t('command-palette:group-navigate'),
      label: t('common:overview'),
      hint: t('components:sidebar.today-recent-captures'),
      icon: 'overview',
      keywords: 'overview home',
      run: () => goTo('overview'),
    },
    {
      id: 'nav-content',
      group: t('command-palette:group-navigate'),
      label: t('common:content'),
      hint: t('components:sidebar.clipboard-history-and-file-transfers'),
      icon: 'history',
      keywords: 'content clipboard files history',
      run: () => goTo('content'),
    },
    {
      id: 'nav-folders',
      group: t('command-palette:group-navigate'),
      label: t('common:folder-sync'),
      hint: t('components:sidebar.incremental-sync-versions-and-trash'),
      icon: 'folder',
      keywords: 'folders sync',
      run: () => goTo('folders'),
    },
    {
      id: 'nav-devices',
      group: t('command-palette:group-navigate'),
      label: t('common:devices-connections'),
      hint: t('components:sidebar.pairing-remote-access-and-connection-preferences'),
      icon: 'devices',
      keywords: 'devices connections pairing server',
      run: () => goTo('devices'),
    },
    {
      id: 'nav-settings',
      group: t('command-palette:group-navigate'),
      label: t('common:settings'),
      hint: t('components:sidebar.monitoring-launch-and-saving-preferences'),
      icon: 'settings',
      keywords: 'settings preferences',
      run: () => goTo('settings'),
    },
    {
      id: 'send-text',
      group: t('command-palette:group-actions'),
      label: t('pages-content-page:send-text'),
      hint: t('command-palette:send-text-hint'),
      icon: 'send',
      keywords: 'send text compose compose',
      run: () => runContentCommand('compose'),
    },
    {
      id: 'search-content',
      group: t('command-palette:group-actions'),
      label: t('pages-content-page:search-content'),
      hint: t('command-palette:search-content-hint'),
      icon: 'search',
      keywords: 'search find content',
      run: () => runContentCommand('search'),
    },
    {
      id: 'send-clipboard',
      group: t('command-palette:group-actions'),
      label: t('pages-clipboard-page:send-current-clipboard'),
      hint: t('command-palette:send-clipboard-hint'),
      icon: 'copy',
      keywords: 'send clipboard capture',
      run: () => runContentCommand('clipboard'),
    },
    {
      id: 'send-files',
      group: t('command-palette:group-actions'),
      label: t('pages-files-page:choose-files'),
      hint: t('command-palette:send-files-hint'),
      icon: 'upload',
      keywords: 'send files upload choose',
      run: () => runContentCommand('files'),
    },
    {
      id: 'toggle-pause',
      group: t('command-palette:group-actions'),
      label: status.paused ? t('components:top-bar.resume-watching') : t('components:top-bar.pause-watching'),
      hint: status.paused ? t('command-palette:resume-hint') : t('command-palette:pause-hint'),
      icon: status.paused ? 'play' : 'pause',
      keywords: 'pause resume sync watching',
      run: () => {
        setPaletteOpen(false);
        void togglePause();
      },
    },
    {
      id: 'refresh',
      group: t('command-palette:group-actions'),
      label: t('components:top-bar.refresh-status'),
      hint: t('command-palette:refresh-hint'),
      icon: 'refresh',
      keywords: 'refresh reload status',
      run: () => {
        setPaletteOpen(false);
        handleRefresh();
      },
    },
    ...THEMES.map<PaletteCommand>((theme) => ({
      id: `theme-${theme.id}`,
      group: t('command-palette:group-appearance'),
      label: t('command-palette:switch-theme', { 0: t(theme.label) }),
      hint: t(theme.description),
      icon: 'palette',
      keywords: 'theme appearance theme color',
      run: () => {
        setPaletteOpen(false);
        setTheme(theme.id);
      },
    })),
    ...LOCALES.map<PaletteCommand>((locale) => ({
      id: `locale-${locale.id}`,
      group: t('command-palette:group-appearance'),
      label: t('command-palette:switch-language', { 0: locale.label }),
      hint: preferences.locale === locale.id ? t('command-palette:current-language') : undefined,
      icon: 'globe',
      keywords: 'language locale chinese english 中文',
      run: () => {
        setPaletteOpen(false);
        setLocale(locale.id);
      },
    })),
  ];

  return (
    <PairingPromptsProvider showToast={showToast}>
      <div className="relative z-10 flex h-full min-h-0">
        <Sidebar page={page} onNavigate={setPage} status={status} />
        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader
            status={status}
            pauseBusy={pauseBusy}
            refreshing={refreshing}
            onTogglePause={() => void togglePause()}
            onRefresh={handleRefresh}
            onOpenCommands={() => setPaletteOpen(true)}
          />
          <main
            ref={mainRef}
            data-scroll-root=""
            onScroll={(event) => setShowScrollTop(event.currentTarget.scrollTop > 320)}
            className="min-h-0 flex-1 overflow-y-auto px-10 py-8 [scrollbar-gutter:stable]"
          >
            <div
              className={cn(
                // The detail is always a right-side drawer, so every page keeps
                // the same reading-width container and the list stays full width.
                'mx-auto w-full max-w-[1120px]',
              )}
            >
              {globalError && (
                <div
                  role="alert"
                  className="mb-5 flex items-start justify-between gap-4 rounded-[12px] border border-danger/20 bg-danger-soft px-4 py-3 text-body text-danger"
                >
                  <div className="flex items-start gap-2.5">
                    <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                    <span className="break-words">{globalError}</span>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg px-2 py-1 text-caption font-semibold transition hover:bg-danger/10"
                    onClick={handleRefresh}
                  >
                    {t('common:retry')}
                  </button>
                </div>
              )}
              {contentReady ? (
                content
              ) : fatalError ? (
                <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                  <Icon name="alert" size={24} className="text-danger" />
                  <p className="mt-4 font-display text-title font-semibold text-ink">{t('app:failed-to-load')}</p>
                  <p className="mt-1 max-w-[540px] text-body leading-relaxed text-muted">{fatalError}</p>
                  <button type="button" className={cn(buttonSecondary, 'mt-4')} onClick={handleRefresh}>
                    {t('common:retry')}
                  </button>
                </div>
              ) : (
                <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
                  <Icon name="spinner" size={24} className="animate-spin text-vermilion" />
                  <p className="mt-4 font-display text-heading font-semibold text-ink">{t('app:loading')}</p>
                  <p className="mt-1 text-body text-muted">
                    {t('app:read-this-devices-clipboard-history-and-settings')}
                  </p>
                </div>
              )}
            </div>
          </main>
        </div>
        {notifications.active && (
          <Notification
            notification={notifications.active}
            queuedCount={notifications.queuedCount}
            draft={notifications.draft}
            onDraftChange={notifications.setDraft}
            busy={notifications.busy}
            error={notifications.error}
            onReply={() => void notifications.reply()}
            onDismiss={notifications.dismiss}
          />
        )}
        <Message toast={toast} onClose={hideToast} />
        <ProgressDock items={activeTransfers} onToast={showToast} />
        {showScrollTop && (
          <button
            type="button"
            aria-label={t('common:back-to-top')}
            title={t('common:back-to-top')}
            onClick={() => mainRef.current?.scrollTo?.({ top: 0, behavior: 'smooth' })}
            className="fixed bottom-6 right-7 z-[65] grid size-11 place-items-center rounded-full border border-line bg-paper-raised text-muted shadow-float transition hover:text-ink"
          >
            <Icon name="arrowUp" size={18} />
          </button>
        )}
        <CommandPalette open={paletteOpen} commands={paletteCommands} onClose={() => setPaletteOpen(false)} />
      </div>
    </PairingPromptsProvider>
  );
}
