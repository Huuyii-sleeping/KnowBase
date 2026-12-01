// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/app-shell';
import { ThemeProvider } from './theme-provider';

const auth = vi.hoisted(() => ({
  user: vi.fn(),
  logout: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));
vi.mock('@/lib/api', () => ({
  authStorage: { getUser: auth.user, subscribe: auth.subscribe },
  authApi: { logout: auth.logout },
}));
const admin = {
  id: 'u1',
  username: 'alex',
  displayName: '知识管理员',
  role: 'ADMIN',
  team: '产品团队',
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
});
function open(role = 'MEMBER') {
  auth.user.mockReturnValue({ ...admin, role });
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/documents']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/documents" element={<p>Document content</p>} />
            <Route path="/search" element={<p>Search content</p>} />
          </Route>
          <Route path="/login" element={<p>Login content</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('template dashboard shell', () => {
  it('preserves admin-only navigation and the real user identity', () => {
    const view = open('MEMBER');
    expect(screen.getByText('Document content')).toBeDefined();
    expect(screen.queryByRole('link', { name: '审核队列' })).toBeNull();
    expect(screen.queryByRole('link', { name: '索引升级' })).toBeNull();
    view.unmount();
    open('ADMIN');
    expect(
      screen.getByRole('link', { name: '审核队列' }).getAttribute('href'),
    ).toBe('/review');
    expect(
      screen.getByRole('link', { name: '索引升级' }).getAttribute('href'),
    ).toBe('/index-upgrades');
    expect(screen.getAllByText('知识管理员').length).toBeGreaterThan(0);
  });
  it('persists collapsed navigation and keeps links accessible', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(localStorage.getItem('knowbase-sidebar-collapsed')).toBe('1');
    expect(
      screen.getByRole('link', { name: '文档库' }).getAttribute('title'),
    ).toBe('文档库');
    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }));
    expect(localStorage.getItem('knowbase-sidebar-collapsed')).toBe('0');
  });
  it('toggles and restores the template theme', () => {
    const view = open();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '切换深色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('knowbase-dashboard-theme')).toBe('dark');
    view.unmount();
    open();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '切换浅色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
  it('opens a named mobile dialog and closes it with Escape', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '打开导航' }));
    const dialog = await screen.findByRole('dialog', { name: '工作区导航' });
    expect(within(dialog).getByRole('link', { name: '文档库' })).toBeDefined();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '打开导航' }),
      ),
    );
  });
  it('focuses search with the shortcut and routes the query through the real router', async () => {
    open();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText('全局搜索'));
    fireEvent.change(screen.getByLabelText('全局搜索'), {
      target: { value: '团队规范' },
    });
    fireEvent.submit(screen.getByRole('search'));
    await screen.findByText('Search content');
    expect((screen.getByLabelText('全局搜索') as HTMLInputElement).value).toBe(
      '团队规范',
    );
  });
  it('uses the account menu to log out', async () => {
    open();
    fireEvent.pointerDown(screen.getByRole('button', { name: '账号菜单' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: '退出登录' }));
    await screen.findByText('Login content');
    expect(auth.logout).toHaveBeenCalledOnce();
  });
  it('keeps theme changes usable when browser storage is unavailable', () => {
    const read = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    const write = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    open();
    fireEvent.click(screen.getByRole('button', { name: '切换深色外观' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeDefined();
    read.mockRestore();
    write.mockRestore();
  });
});
