import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { DocumentResource } from '@/components/document-resource';
import { RequestFailure } from '@/components/request-failure';
import { documentsApi, type ResolvedSource } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

function locationLabel(location: ResolvedSource['location']): string {
  switch (location.kind) {
    case 'pdf':
      return `第 ${location.page} 页`;
    case 'slide':
      return `第 ${location.slide} 张幻灯片`;
    case 'sheet':
      return location.cellRange
        ? `工作表 ${location.sheet} · ${location.cellRange}`
        : `工作表 ${location.sheet}`;
    case 'original':
      return '页码或位置未知，请在原件中核对。';
  }
}

export function SourcePage() {
  const { id } = useParams<{ id: string }>();
  const { search } = useLocation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    source?: ResolvedSource;
    error?: RequestFailureInfo;
  }>();
  const key = `${id}${search}`;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void documentsApi.resolveSource(id, search, controller.signal).then(
      (source) => {
        if (!controller.signal.aborted) setResult({ key, source });
      },
      (error) => {
        if (!controller.signal.aborted)
          setResult({ key, error: requestFailure(error) });
      },
    );
    return () => controller.abort();
  }, [id, search, key, attempt]);

  if (!result || result.key !== key) return <p>正在读取引用来源…</p>;
  if (result.error) {
    const failure =
      result.error.code === 'CONFLICT'
        ? { ...result.error, message: '引用来源已更新，请重新检索或提问。' }
        : result.error;
    return (
      <RequestFailure
        title="无法打开引用来源"
        failure={failure}
        onRetry={() => {
          setResult(undefined);
          setAttempt((value) => value + 1);
        }}
      />
    );
  }
  const source = result.source;
  if (!source) return null;
  return (
    <section>
      <h1 className="break-all text-2xl font-semibold">{source.title}</h1>
      <p className="mb-4 mt-2 text-sm text-muted-foreground">
        v{source.version} · {locationLabel(source.location)}
      </p>
      {source.location.kind === 'original' &&
        source.mimeType !== 'application/pdf' && (
          <Link
            className="mb-4 inline-block text-sm underline"
            to={`/documents/${id}`}
          >
            查看文档与解析证据
          </Link>
        )}
      <DocumentResource
        objectKey={source.storageKey}
        mimeType={source.mimeType}
        excerpt={source.excerpt}
        page={source.location.kind === 'pdf' ? source.location.page : undefined}
      />
    </section>
  );
}
