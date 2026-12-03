import { describe, it, expect, vi } from 'vitest';
vi.mock('../../users/entities/user.entity', () => ({ User: class {} }));
import { VectorSwitchService } from './vector-switch.service';
function fixture() {
  const user = { active: true, role: 'ADMIN' },
    target = {
      name: 'kb_vector_' + 'a'.repeat(32),
      space_id: 'f'.repeat(64),
      dimensions: 2,
      state: 'building',
    };
  const manager = {
      query: vi.fn(async (sql: string) =>
        sql.includes('SELECT * FROM kh_vector_route')
          ? [{ collection_name: target.name }]
          : [],
      ),
    },
    source = {
      getRepository: () => ({ findOneBy: async () => user }),
      transaction: async (fn: any) => fn(manager),
    };
  const routes = {
    legacy: false,
    snapshots: vi
      .fn()
      .mockResolvedValue([
        { documentId: 'doc', version: 1, contentId: 'c', generation: 'g' },
      ]),
  };
  const migration = {
    target: vi.fn().mockResolvedValue(target),
    verify: vi.fn(),
  };
  const catalog = { pointAlias: vi.fn() };
  const service = new VectorSwitchService(
    source as any,
    { fingerprint: target.space_id, dimensions: 2 } as any,
    routes as any,
    migration as any,
    catalog as any,
  );
  return { user, target, manager, source, routes, migration, catalog, service };
}
describe('verified vector switch', () => {
  it('only changes route after complete proof verification and alias update', async () => {
    const f = fixture();
    expect(
      await f.service.switch('admin', f.target.name, 'milvus'),
    ).toMatchObject({ backend: 'milvus', verifiedDocuments: 1 });
    expect(f.catalog.pointAlias).toHaveBeenCalledWith(f.target);
    expect(f.manager.query.mock.calls.at(-1)![0]).toContain(
      'UPDATE kh_vector_route',
    );
  });
  it.each([
    'disabled',
    'member',
    'legacy',
    'space',
    'verification',
    'scope',
    'alias',
  ])('refuses %s without route update', async (mode) => {
    const f = fixture();
    if (mode === 'disabled') f.user.active = false;
    if (mode === 'member') f.user.role = 'MEMBER';
    if (mode === 'legacy') f.routes.legacy = true;
    if (mode === 'space') f.target.dimensions = 3;
    if (mode === 'verification')
      f.migration.verify.mockRejectedValue(Error('readback'));
    if (mode === 'scope') f.routes.snapshots.mockResolvedValueOnce([]);
    if (mode === 'alias')
      f.catalog.pointAlias.mockRejectedValue(Error('offline'));
    await expect(
      f.service.switch('admin', f.target.name, 'milvus'),
    ).rejects.toThrow();
    expect(
      f.manager.query.mock.calls.some(([sql]) =>
        sql.includes('UPDATE kh_vector_route'),
      ),
    ).toBe(false);
  });
  it('rollback verifies ES without requiring online Milvus or changing an alias', async () => {
    const f = fixture();
    await f.service.switch('admin', f.target.name, 'elasticsearch');
    expect(f.migration.verify).toHaveBeenCalledWith(
      f.target,
      expect.any(Array),
      false,
    );
    expect(f.catalog.pointAlias).not.toHaveBeenCalled();
  });
});
