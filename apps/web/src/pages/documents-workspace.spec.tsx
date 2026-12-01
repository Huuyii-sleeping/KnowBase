// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { documentsApi, type DocumentListResult } from '@/lib/api';
import { documentFixture } from '@/test-fixtures/document';
import { DocumentsPage } from './documents-page';

vi.mock('@/lib/api', () => ({ documentsApi: { list: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  localStorage.clear();
});
const documents = [
  documentFixture({
    id: 'old',
    title: 'B document',
    updatedAt: '2026-11-01T00:00:00Z',
  }),
  documentFixture({
    id: 'new',
    title: 'A document',
    updatedAt: '2026-12-01T00:00:00Z',
  }),
];
const result: DocumentListResult = {
  items: documents,
  page: 1,
  pageSize: 20,
  total: 2,
};
function open() {
  render(
    <MemoryRouter>
      <DocumentsPage />
    </MemoryRouter>,
  );
}

describe('document collection template', () => {
  it('changes between accessible grid and list views without reloading data', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue(result);
    open();
    await screen.findByRole('region', { name: '文档网格' });
    expect(
      within(screen.getByRole('region', { name: '文档网格' })).getAllByRole(
        'article',
      ),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
    expect(screen.getByRole('table')).toBeDefined();
    expect(
      screen.getByRole('link', { name: 'A document' }).getAttribute('href'),
    ).toBe('/documents/new');
    expect(localStorage.getItem('knowbase-documents-view')).toBe('list');
    expect(documentsApi.list).toHaveBeenCalledOnce();
  });
  it('changes server-backed filters and preserves the list view', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue(result);
    open();
    await screen.findByRole('region', { name: '文档网格' });
    fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
    fireEvent.click(screen.getByRole('button', { name: '已发布' }));
    await vi.waitFor(() =>
      expect(documentsApi.list).toHaveBeenLastCalledWith({
        status: 'PUBLISHED',
        keyword: undefined,
        page: 1,
        pageSize: 20,
      }),
    );
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('搜索文档标题或文件名'), {
      target: { value: '设计规范' },
    });
    fireEvent.submit(
      screen.getByLabelText('搜索文档标题或文件名').closest('form')!,
    );
    await vi.waitFor(() =>
      expect(documentsApi.list).toHaveBeenLastCalledWith({
        status: 'PUBLISHED',
        keyword: '设计规范',
        page: 1,
        pageSize: 20,
      }),
    );
  });
  it('sorts only the loaded page without mutating the source list', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue(result);
    open();
    const grid = await screen.findByRole('region', { name: '文档网格' });
    expect(within(grid).getAllByRole('article')[0].textContent).toContain(
      'A document',
    );
    fireEvent.pointerDown(
      screen.getByRole('button', { name: /本页最近更新/ }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: '本页标题 Z–A' }),
    );
    expect(within(grid).getAllByRole('article')[0].textContent).toContain(
      'B document',
    );
    expect(documents[0].id).toBe('old');
    expect(documentsApi.list).toHaveBeenCalledOnce();
  });
  it('ignores old list responses after a filter change', async () => {
    let resolve!: (value: DocumentListResult) => void;
    vi.mocked(documentsApi.list)
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce({
        ...result,
        items: [documentFixture({ title: 'Filtered document' })],
      });
    open();
    fireEvent.click(screen.getByRole('button', { name: '已发布' }));
    await screen.findByRole('link', { name: 'Filtered document' });
    await act(async () => resolve(result));
    expect(screen.queryByRole('link', { name: 'A document' })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Filtered document' }),
    ).toBeDefined();
  });
  it('opens upload from the create menu and releases pointer interaction after closing it', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue(result);
    open();
    await screen.findByRole('region', { name: '文档网格' });
    fireEvent.pointerDown(screen.getByRole('button', { name: '添加知识' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: '上传文档' }));
    await screen.findByRole('dialog', { name: '上传文档' });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await vi.waitFor(() =>
      expect(document.body.style.pointerEvents).not.toBe('none'),
    );
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '添加知识' }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
    expect(screen.getByRole('table')).toBeDefined();
  });
  it('restores focus to the direct web import button when the dialog is dismissed', async () => {
    vi.mocked(documentsApi.list).mockResolvedValue(result);
    open();
    const trigger = screen.getByRole('button', { name: '导入网页' });
    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: '导入网页' });
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
