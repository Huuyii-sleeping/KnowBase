import { Outlet, useLocation } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { ToastHost } from '@/components/toast';
import { authStorage } from '@/lib/api';
import { DashboardSidebar } from '@/components/dashboard/sidebar';
import { DashboardTopbar } from '@/components/dashboard/topbar';

// Adapted from the supplied dashboard-layout: separate sidebar and an inset,
// framed workspace. Existing React Router routes continue to own navigation.
export function AppShell() {
  const location = useLocation();
  const [user, setUser] = useState(authStorage.getUser);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('knowbase-sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => authStorage.subscribe(() => setUser(authStorage.getUser())),
    [],
  );
  useEffect(() => {
    setMobileOpen(false);
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [location.pathname]);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(min-width: 768px)');
    const resize = () => {
      if (media.matches) setMobileOpen(false);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const toggleSidebar = () =>
    setCollapsed((current) => {
      try {
        localStorage.setItem('knowbase-sidebar-collapsed', current ? '0' : '1');
      } catch {
        /* Keep the session usable without browser storage. */
      }
      return !current;
    });
  return (
    <div className="dashboard-layout flex h-svh gap-0 overflow-hidden md:gap-5 lg:gap-6">
      <a
        href="#main-content"
        className="sr-only z-[80] rounded-lg bg-primary p-3 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        跳到主要内容
      </a>
      <DashboardSidebar
        user={user}
        collapsed={collapsed}
        onToggle={toggleSidebar}
        mobileOpen={mobileOpen}
        onMobileChange={setMobileOpen}
        onMobileClosed={() => mobileTriggerRef.current?.focus()}
      />
      <div className="flex min-w-0 flex-1 flex-col md:py-1.5 md:pr-1.5">
        <div className="dashboard-frame flex min-h-0 flex-1 flex-col overflow-hidden border bg-background md:rounded-2xl">
          <DashboardTopbar
            mobileTriggerRef={mobileTriggerRef}
            onOpenMobile={() => setMobileOpen(true)}
          />
          <div
            ref={scrollRef}
            className="dashboard-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <main
              id="main-content"
              tabIndex={-1}
              className="mx-auto min-h-[calc(100%-52px)] w-full max-w-[1440px] px-4 py-6 outline-none sm:px-6 md:px-7 md:py-8 xl:px-10"
            >
              <div key={location.pathname} className="page-enter">
                <Outlet />
              </div>
            </main>
            <footer className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 pb-5 pt-3 text-[10px] text-muted-foreground sm:px-6 md:px-7 xl:px-10">
              <span>KnowBase · 团队知识空间</span>
              <span>文档沉淀 · 知识连接 · 有据可依</span>
            </footer>
          </div>
        </div>
      </div>
      <ToastHost />
    </div>
  );
}
