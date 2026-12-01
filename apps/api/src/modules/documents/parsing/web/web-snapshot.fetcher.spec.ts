import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:https', () => ({ request: vi.fn() }));
import { WebSnapshotFetcher } from './web-snapshot.fetcher';
afterEach(() => vi.resetAllMocks());
beforeEach(() => {
  vi.mocked(lookup).mockResolvedValue([
    { address: '1.1.1.1', family: 4 },
  ] as any);
});
function response(
  body: Buffer,
  headers: Record<string, string> = {
    'content-type': 'text/html; charset=UTF-8',
  },
  code = 200,
) {
  const stream = Object.assign(Readable.from([body]), {
    statusCode: code,
    headers,
  });
  vi.mocked(request).mockImplementationOnce(
    (_url: any, _options: any, callback: any) =>
      Object.assign(new EventEmitter(), {
        end: () => queueMicrotask(() => callback(stream)),
      }) as any,
  );
  return stream;
}
describe('controlled webpage capture', () => {
  it('pins the resolved public address and saves a stable original snapshot hash', async () => {
    response(Buffer.from('<main>正文</main>'));
    const result = await new WebSnapshotFetcher().capture(
      'https://example.com/a',
    );
    expect(result).toMatchObject({
      html: '<main>正文</main>',
      finalUrl: 'https://example.com/a',
    });
    expect(result.sha256).toHaveLength(64);
    const options = vi.mocked(request).mock.calls[0][1] as any;
    const callback = vi.fn();
    options.lookup('example.com', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: '1.1.1.1', family: 4 },
    ]);
    expect(options.headers.Authorization).toBeUndefined();
  });
  it('rejects mixed private DNS and validates every redirect destination before connecting', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([
      { address: '1.1.1.1', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ] as any);
    await expect(
      new WebSnapshotFetcher().capture('https://example.com'),
    ).rejects.toThrow('not public');
    expect(request).not.toHaveBeenCalled();
    response(
      Buffer.from(''),
      { location: 'https://internal.example/path' },
      302,
    );
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: '1.1.1.1', family: 4 }] as any)
      .mockResolvedValueOnce([{ address: '10.0.0.1', family: 4 }] as any);
    await expect(
      new WebSnapshotFetcher().capture('https://example.com'),
    ).rejects.toThrow('not public');
    expect(request).toHaveBeenCalledOnce();
  });
  it('rejects unsupported responses, oversized bodies and invalid UTF-8', async () => {
    response(Buffer.from('pdf'), { 'content-type': 'application/pdf' });
    await expect(
      new WebSnapshotFetcher().capture('https://example.com'),
    ).rejects.toThrow('UTF-8 HTML');
    response(Buffer.alloc(5 * 1024 * 1024 + 1));
    await expect(
      new WebSnapshotFetcher().capture('https://example.com'),
    ).rejects.toThrow('budget');
    response(Buffer.from([0xff]));
    await expect(
      new WebSnapshotFetcher().capture('https://example.com'),
    ).rejects.toThrow();
  });
});

describe('web acceptance response and redirect regressions', () => {
  it.each([
    '198.18.0.118',
    '198.19.255.254',
    '169.254.169.254',
    '::ffff:127.0.0.1',
  ])(
    'rejects reserved/private DNS %s before transport',
    async (address) => {
      vi.mocked(lookup).mockResolvedValueOnce([
        { address, family: address.includes(':') ? 6 : 4 },
      ] as any);
      await expect(
        new WebSnapshotFetcher().capture('https://example.com/'),
      ).rejects.toThrow('not public');
      expect(request).not.toHaveBeenCalled();
    },
  );
  it('follows only bounded validated public redirects and retains requested/final identities', async () => {
    response(Buffer.from(''), { location: '/redirected' }, 302);
    response(Buffer.from('<main>公开验收731件</main>'));
    const result = await new WebSnapshotFetcher().capture(
      'https://example.com/start#fragment',
    );
    expect(result.requestedUrl).toBe('https://example.com/start');
    expect(result.finalUrl).toBe('https://example.com/redirected');
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.html).toContain('731');
    vi.mocked(request).mockClear();
    for (let i = 0; i < 4; i++)
      response(Buffer.from(''), { location: '/loop' }, 302);
    await expect(
      new WebSnapshotFetcher().capture('https://example.com/loop'),
    ).rejects.toThrow('redirect budget');
    expect(request).toHaveBeenCalledTimes(4);
  });
  it.each([
    'http://127.0.0.1/',
    'http://169.254.169.254/',
    'file:///etc/passwd',
    'https://user:secret@example.com/',
    'http://example.com:8080/',
  ])(
    'never connects to a redirect target outside policy: %s',
    async (target) => {
      response(Buffer.from(''), { location: target }, 302);
      if (
        target.startsWith('http://127.') ||
        target.startsWith('http://169.')
      )
        vi.mocked(lookup)
          .mockResolvedValueOnce([
            { address: '1.1.1.1', family: 4 },
          ] as any)
          .mockResolvedValueOnce([
            { address: new URL(target).hostname, family: 4 },
          ] as any);
      await expect(
        new WebSnapshotFetcher().capture('https://example.com/start'),
      ).rejects.toThrow();
      expect(request).toHaveBeenCalledOnce();
    },
  );
  it.each([
    [
      Buffer.from(' \n'),
      { 'content-type': 'text/html; charset=utf-8' },
      200,
    ],
    [
      Buffer.from('<p>wrong charset</p>'),
      { 'content-type': 'text/html; charset=gbk' },
      200,
    ],
    [
      Buffer.from('<p>compressed</p>'),
      { 'content-type': 'text/html', 'content-encoding': 'gzip' },
      200,
    ],
    [Buffer.from('<p>error</p>'), { 'content-type': 'text/html' }, 500],
  ])(
    'rejects empty, non-UTF8, encoded and non-200 responses',
    async (body, headers, status) => {
      response(
        body as Buffer,
        headers as Record<string, string>,
        status as number,
      );
      await expect(
        new WebSnapshotFetcher().capture('https://example.com/'),
      ).rejects.toThrow();
    },
  );
});
