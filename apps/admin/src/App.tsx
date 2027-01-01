import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AuditResponse, DevicesResponse, LoginResponse, QueueResponse, StatusResponse } from '@necto/web-shared';
import { ApiError, fetchAudit, fetchDevices, fetchQueue, fetchStatus, logout } from '@/lib/api';
import { clearSession, readSession, type AdminSession } from '@/lib/session';
import { cn } from '@/lib/cn';
import type { DashboardData, PageKey } from '@/lib/types';
import { AppShell } from '@/components';
import { InlineError, PageHeader, PageSkeleton } from '@/components';
import { buttonPrimary, panel } from '@/styles/ui';
import { LoginPage } from '@/pages/login';
import { OverviewPage } from '@/pages/overview';
import { DevicesPage } from '@/pages/devices';
import { QueuePage } from '@/pages/queue';
import { StoragePage } from '@/pages/storage';
import { AuditPage } from '@/pages/audit';
import { SendPage } from '@/pages/send';
import { SettingsPage } from '@/pages/settings';

const paths: Record<PageKey, string> = {
  overview: '/',
  devices: '/devices',
  queue: '/queue',
  storage: '/storage',
  audit: '/audit',
  send: '/send',
  settings: '/settings',
};

const titles: Record<PageKey | 'notFound', string> = {
  overview: '总览',
  devices: '设备',
  queue: '队列',
  storage: '存储',
  audit: '审计',
  send: '发送',
  settings: '队列设置',
  notFound: '页面未找到',
};

function pageFromPath(pathname: string): PageKey | 'notFound' {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const match = (Object.entries(paths) as [PageKey, string][]).find(([, path]) => path === normalized);
  return match ? match[0] : 'notFound';
}

function NotFoundPage({ onHome }: { onHome: () => void }) {
  return (
    <>
      <PageHeader eyebrow="404 · 页面未找到" title="页面未找到" description="这个地址不属于管理台的任何页面。" />
      <section className={cn(panel, 'flex min-h-[330px] flex-col items-center justify-center gap-[17px] text-center')}>
        <p className="font-display text-metric font-semibold leading-none tracking-[-0.08em] text-vermilion">404</p>
        <button type="button" className={buttonPrimary} onClick={onHome}>
          返回总览
        </button>
      </section>
    </>
  );
}

export default function App() {
  const [session, setSession] = useState<AdminSession | null>(() => readSession());
  const [page, setPage] = useState<PageKey | 'notFound'>(() => pageFromPath(window.location.pathname));
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(() => readSession() !== null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [notice, setNotice] = useState('');

  const expireSession = useCallback(() => {
    clearSession();
    setSession(null);
    setData(null);
    setLoading(false);
    setRefreshing(false);
    setLoggingOut(false);
    setNotice('会话已过期，请重新登录。');
  }, []);

  useEffect(() => {
    function onPopState() {
      setPage(pageFromPath(window.location.pathname));
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    document.title = `${titles[page]} · Necto 结绳管理台`;
  }, [page]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    let inFlight = false;
    let controller: AbortController | null = null;

    async function load() {
      if (inFlight) return;
      inFlight = true;
      controller = new AbortController();
      const signal = controller.signal;
      try {
        const [status, devices, queue, audit] = await Promise.all([
          fetchStatus(signal),
          fetchDevices(signal),
          fetchQueue({ limit: 100 }, signal),
          fetchAudit({ limit: 100 }, signal),
        ]);
        if (cancelled) return;
        const mapped: DashboardData = {
          status: status as StatusResponse,
          devices: (devices as DevicesResponse).devices,
          queue: (queue as QueueResponse).items,
          audit: (audit as AuditResponse).items,
        };
        setData(mapped);
        setError(null);
        setLastUpdated(Date.now());
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        if (caught instanceof ApiError && caught.status === 401) {
          if (!cancelled) expireSession();
          return;
        }
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : '无法加载管理台数据。');
        }
      } finally {
        inFlight = false;
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearInterval(timer);
    };
  }, [session, refreshNonce, expireSession]);

  function navigate(next: PageKey) {
    const path = paths[next];
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setPage(next);
    window.scrollTo(0, 0);
  }

  function handleAuthenticated(_result: LoginResponse) {
    const next = readSession();
    if (!next) return;
    setSession(next);
    setData(null);
    setLoading(true);
    setError(null);
    setNotice('');
    setLastUpdated(0);
    setPage('overview');
    if (window.location.pathname !== '/') window.history.replaceState({}, '', '/');
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      // Clearing local state is still the safe action when the server is
      // unreachable. The server-side token expires or can be revoked locally.
    } finally {
      clearSession();
      setSession(null);
      setData(null);
      setLoading(false);
      setLoggingOut(false);
      setNotice('');
      setPage('overview');
      if (window.location.pathname !== '/') window.history.replaceState({}, '', '/');
    }
  }

  function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNonce((value) => value + 1);
  }

  if (!session) {
    return <LoginPage onAuthenticated={handleAuthenticated} notice={notice} />;
  }

  let content: ReactNode;
  if (page === 'notFound') {
    content = <NotFoundPage onHome={() => navigate('overview')} />;
  } else if (!data && loading) {
    content = <PageSkeleton />;
  } else if (!data) {
    content = (
      <>
        <PageHeader
          eyebrow="CONNECTION · 连接"
          title="无法加载管理台数据"
          description="会话仍然有效，但本次数据请求失败。"
        />
        <section className={panel}>
          <InlineError message={error ?? '无法加载管理台数据。'} onRetry={handleRefresh} />
        </section>
      </>
    );
  } else {
    const pageContent =
      page === 'overview' ? (
        <OverviewPage data={data} onNavigate={navigate} />
      ) : page === 'devices' ? (
        <DevicesPage data={data} onNavigate={navigate} />
      ) : page === 'queue' ? (
        <QueuePage data={data} />
      ) : page === 'storage' ? (
        <StoragePage data={data} />
      ) : page === 'audit' ? (
        <AuditPage data={data} />
      ) : page === 'settings' ? (
        <SettingsPage />
      ) : (
        <SendPage />
      );
    content = (
      <>
        {error && <InlineError message={error} onRetry={handleRefresh} />}
        {pageContent}
      </>
    );
  }

  return (
    <AppShell
      session={session}
      page={page}
      onNavigate={navigate}
      onLogout={() => void handleLogout()}
      loggingOut={loggingOut}
      onRefresh={handleRefresh}
      refreshing={refreshing}
      lastUpdated={lastUpdated}
    >
      {content}
    </AppShell>
  );
}
