// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { documentsApi } from '@/lib/api';
import { httpError } from '@/lib/api-error';
import { documentFixture } from '@/test-fixtures/document';
import { DashboardPage } from './dashboard-page';

vi.mock('@/lib/api', () => ({ documentsApi: { list: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function open() {
  render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );
}

describe('template workspace home', () => {
  it('renders real recent documents, useful destinations and a dismissible guide', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue({
      items: [documentFixture()],
      page: 1,
      pageSize: 4,
      total: 1,
    });
    open();
    const document = await screen.findByRole('link', {
      name: /Uploaded document/,
    });
    expect(document.getAttribute('href')).toBe('/documents/saved');
    expect(documentsApi.list).toHaveBeenCalledWith({ page: 1, pageSize: 4 });
    expect(
      screen.getByRole('link', { name: /向知识库提问/ }).getAttribute('href'),
    ).toBe('/ask');
    fireEvent.click(screen.getByRole('button', { name: '收起使用指南' }));
    expect(screen.queryByRole('region', { name: '知识使用指南' })).toBeNull();
    expect(
      screen.getByRole('link', { name: /Uploaded document/ }),
    ).toBeDefined();
  });
  it('offers document creation when the real list is empty', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 4,
      total: 0,
    });
    open();
    await screen.findByText('从第一份文档开始');
    fireEvent.click(screen.getByRole('button', { name: '上传第一份文档' }));
    expect(
      await screen.findByRole('dialog', { name: '上传文档' }),
    ).toBeDefined();
  });
  it('shows a safe failure and retries reads only on explicit action', async () => {
    vi.mocked(documentsApi.list)
      .mockRejectedValueOnce(httpError(503, { message: 'private database' }))
      .mockResolvedValueOnce({ items: [], page: 1, pageSize: 4, total: 0 });
    open();
    expect((await screen.findByRole('alert')).textContent).not.toContain(
      'private',
    );
    expect(documentsApi.list).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '重新尝试' }));
    await screen.findByText('从第一份文档开始');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('uses the existing web import flow', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 4,
      total: 0,
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: /导入网页/ }));
    expect(
      await screen.findByRole('dialog', { name: '导入网页' }),
    ).toBeDefined();
  });
  it('restores the actual shortcut button after dismissing upload', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue({
      items: [],
      page: 1,
      pageSize: 4,
      total: 0,
    });
    open();
    const trigger = screen.getByRole('button', { name: /上传文档 把文件/ });
    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: '上传文档' });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
