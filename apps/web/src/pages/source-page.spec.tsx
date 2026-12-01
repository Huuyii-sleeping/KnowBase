/** @vitest-environment happy-dom */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentsApi } from '@/lib/api';
import { createApiError } from '@/lib/api-error';
import { sourceHref } from '@/lib/source-href';
import { SourcePage } from './source-page';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const href = sourceHref('doc', 2, {
  version: 2,
  contentId: 'body',
  generation: 'gen',
  chunkIndex: 0,
});
const source = {
  title: 'Document',
  version: 2,
  storageKey: 'original/fixture.pdf',
  mimeType: 'application/pdf',
};

function openSource() {
  render(
    <MemoryRouter initialEntries={[href]}>
      <Routes>
        <Route path="/sources/:id" element={<SourcePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('source links', () => {
  it('uses the authorized reference and opens the indicated PDF page', async () => {
    const resolve = vi
      .spyOn(documentsApi, 'resolveSource')
      .mockResolvedValue({ ...source, location: { kind: 'pdf', page: 2 } });
    vi.spyOn(documentsApi, 'resourceAccess').mockResolvedValue({
      url: '/ticket',
      expiresInSeconds: 60,
    });
    openSource();
    await screen.findByText('v2 · 第 2 页');
    expect(resolve).toHaveBeenCalledWith(
      'doc',
      '?version=2&contentId=body&generation=gen&chunkIndex=0',
      expect.anything(),
    );
    expect((await screen.findByTitle('原件')).getAttribute('src')).toBe(
      '/ticket#page=2',
    );
  });

  it('reports a stale source without requesting an object ticket', async () => {
    vi.spyOn(documentsApi, 'resolveSource').mockRejectedValue(
      createApiError('CONFLICT'),
    );
    const ticket = vi.spyOn(documentsApi, 'resourceAccess');
    openSource();
    await screen.findByText('引用来源已更新，请重新检索或提问。');
    expect(ticket).not.toHaveBeenCalled();
  });

  it('retains document detail links for older results without revision data', () => {
    expect(sourceHref('doc')).toBe('/documents/doc');
  });
});
