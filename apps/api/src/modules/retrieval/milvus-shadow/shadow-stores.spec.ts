import { describe, it, expect, vi } from 'vitest';
import { ShadowSourceStore } from './shadow-source.store';
import { ShadowManifestStore } from './shadow-manifest.store';
import { collectionForRun } from './shadow-contract';
import { Document } from '../../documents/entities/document.entity';
import { User } from '../../users/entities/user.entity';
import { fixtureChunk } from './shadow.fixture';
vi.mock('../../documents/entities/document.entity', () => ({
  Document: class Document {},
  DocumentStatus: { PUBLISHED: 'PUBLISHED' },
}));
vi.mock('../../users/entities/user.entity', () => ({ User: class User {} }));
const c = fixtureChunk(),
  user = { id: c.documentId } as any;
describe('current shadow source access', () => {
  function fixture() {
    const account = { ...user, active: true, role: 'MEMBER' };
    const document = {
      id: c.documentId,
      contentId: c.contentId,
      status: 'PUBLISHED',
      version: 1,
    };
    const users = { findOneBy: vi.fn().mockResolvedValue(account) };
    const documents = { findByIds: vi.fn().mockResolvedValue([document]) };
    const source = {
      getRepository: (entity: unknown) =>
        entity === User ? users : entity === Document ? documents : undefined,
      query: vi
        .fn()
        .mockResolvedValue([
          { document_id: c.documentId, version: 1, generation: c.generation },
        ]),
    };
    const access = { canView: vi.fn().mockReturnValue(true) };
    return {
      account,
      document,
      users,
      documents,
      source,
      access,
      store: new ShadowSourceStore(source as any, access as any),
    };
  }
  it('reloads account and exact current version/generation, never trusting caller role', async () => {
    const f = fixture();
    expect(await f.store.current({ ...user, role: 'ADMIN' }, [c])).toEqual([c]);
    expect(f.access.canView.mock.calls[0][1].role).toBe('MEMBER');
    expect(await f.store.current(user, [{ ...c, version: 2 }])).toEqual([]);
    f.source.query.mockResolvedValue([]);
    expect(await f.store.visible(user, [c.documentId])).toEqual([]);
  });
  it.each(['revoked', 'disabled', 'draft', 'version', 'deleted'])(
    'excludes %s',
    async (mode) => {
      const f = fixture();
      if (mode === 'revoked') f.access.canView.mockReturnValue(false);
      if (mode === 'disabled') f.account.active = false;
      if (mode === 'draft') f.document.status = 'DRAFT';
      if (mode === 'version') f.document.version = 2;
      if (mode === 'deleted') f.documents.findByIds.mockResolvedValue([]);
      expect(await f.store.visible(user, [c.documentId])).toEqual([]);
    },
  );
  it('rejects invalid or oversized scope without querying', async () => {
    const f = fixture();
    await expect(f.store.visible(user, ['bad'])).rejects.toThrow('scope');
    await expect(
      f.store.visible(user, [c.documentId, c.documentId]),
    ).rejects.toThrow('scope');
    expect(await f.store.visible(user, [])).toEqual([]);
    expect(f.source.query).not.toHaveBeenCalled();
  });
});
describe('shadow manifest persistence', () => {
  function fixture() {
    const runner = {
      connect: vi.fn(),
      query: vi.fn().mockResolvedValue([{ locked: true }]),
      release: vi.fn(),
    };
    const source = {
      createQueryRunner: () => runner,
      query: vi.fn().mockResolvedValue([{ document_id: c.documentId }]),
    };
    return { runner, source, store: new ShadowManifestStore(source as any) };
  }
  it('unlocks and releases even if work fails', async () => {
    const f = fixture();
    await expect(
      f.store.exclusive(c.documentId, c.documentId, async () => {
        throw new Error('failure');
      }),
    ).rejects.toThrow('failure');
    expect(f.runner.query.mock.calls[1][0]).toContain('pg_advisory_unlock');
    expect(f.runner.release).toHaveBeenCalledOnce();
  });
  it('rejects concurrent ownership without running or unlocking another session', async () => {
    const f = fixture();
    f.runner.query.mockResolvedValue([{ locked: false }]);
    const work = vi.fn();
    await expect(
      f.store.exclusive(c.documentId, c.documentId, work),
    ).rejects.toThrow('already running');
    expect(work).not.toHaveBeenCalled();
    expect(f.runner.query).toHaveBeenCalledOnce();
    expect(f.runner.release).toHaveBeenCalledOnce();
  });
  it('persists ready and rejects collection/space mismatch or conflicting resume', async () => {
    const f = fixture(),
      name = collectionForRun(c.documentId);
    await f.store.put(
      c.documentId,
      name,
      c.embeddingSpaceId,
      c,
      'ready',
      1,
      'digest',
    );
    expect(f.source.query.mock.calls[0][1][7]).toBe('ready');
    await expect(
      f.store.put(c.documentId, 'other', c.embeddingSpaceId, c, 'ready'),
    ).rejects.toThrow('ownership');
    f.source.query.mockResolvedValue([]);
    await expect(
      f.store.put(c.documentId, name, c.embeddingSpaceId, c, 'ready'),
    ).rejects.toThrow('configuration');
  });
});
