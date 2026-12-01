import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  BookOpen,
  Globe2,
  Grid2X2,
  List,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import {
  documentsApi,
  type DocumentMeta,
  type DocumentStatus,
} from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { RequestFailure } from '@/components/request-failure';
import { UploadDialog } from '@/components/upload-dialog';
import { WebImportDialog } from '@/components/web-import-dialog';
import { DocumentCollection } from '@/components/document-collection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { cn } from '@/lib/utils';

const STATUS_FILTERS: { value: DocumentStatus | 'ALL'; label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'DRAFT', label: '草稿' },
  { value: 'PENDING_REVIEW', label: '待审核' },
  { value: 'PUBLISHED', label: '已发布' },
  { value: 'REJECTED', label: '已驳回' },
];
const SORT_LABELS = {
  recent: '本页最近更新',
  ascending: '本页标题 A–Z',
  descending: '本页标题 Z–A',
};
const PAGE_SIZE = 20;

export function DocumentsPage() {
  const [items, setItems] = useState<DocumentMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<DocumentStatus | 'ALL'>('ALL');
  const [keyword, setKeyword] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<RequestFailureInfo | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('knowbase-documents-view') === 'list'
        ? 'list'
        : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [sort, setSort] = useState<keyof typeof SORT_LABELS>('recent');
  const createTrigger = useRef<HTMLButtonElement>(null);
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const returnDialogFocus = () => {
    if (dialogTrigger.current?.isConnected) dialogTrigger.current.focus();
  };
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await documentsApi.list({
        status: status === 'ALL' ? undefined : status,
        keyword: keyword || undefined,
        page,
        pageSize: PAGE_SIZE,
      });
      if (current !== sequence.current) return;
      setItems(result.items);
      setTotal(result.total);
    } catch (e) {
      if (current === sequence.current) {
        setError(requestFailure(e));
        setItems([]);
        setTotal(0);
      }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [status, keyword, page]);
  useEffect(() => {
    void load();
    return () => {
      sequence.current += 1;
    };
  }, [load]);
  const visible = useMemo(
    () =>
      [...items].sort((a, b) =>
        sort === 'recent'
          ? b.updatedAt.localeCompare(a.updatedAt)
          : (sort === 'ascending' ? 1 : -1) *
            a.title.localeCompare(b.title, 'zh-CN'),
      ),
    [items, sort],
  );
  const changeView = (next: 'grid' | 'list') => {
    setView(next);
    try {
      localStorage.setItem('knowbase-documents-view', next);
    } catch {
      /* Persist when storage is available. */
    }
  };
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        eyebrow="Document library"
        title="团队文档库"
        description="把分散的资料，整理成团队随时可用的知识。"
        actions={
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={(event) => {
                dialogTrigger.current = event.currentTarget;
                setWebOpen(true);
              }}
            >
              <Globe2 size={15} />
              导入网页
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button ref={createTrigger}>
                  添加知识
                  <Plus size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => {
                    dialogTrigger.current = createTrigger.current;
                    setUploadOpen(true);
                  }}
                >
                  <Upload />
                  上传文档
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    dialogTrigger.current = createTrigger.current;
                    setWebOpen(true);
                  }}
                >
                  <Globe2 />
                  导入网页
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b">
        <div
          aria-label="按文档状态筛选"
          className="flex max-w-full gap-1 overflow-x-auto"
        >
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              aria-pressed={status === filter.value}
              className={cn(
                'document-tab',
                status === filter.value && 'document-tab-active',
              )}
              onClick={() => {
                setStatus(filter.value);
                setPage(1);
              }}
            >
              {filter.value === 'ALL' && <BookOpen size={15} />} {filter.label}
            </button>
          ))}
        </div>
        <div className="mb-2 flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="text-muted-foreground"
              >
                <ArrowDownWideNarrow size={14} />
                <span className="hidden sm:inline">{SORT_LABELS[sort]}</span>
                <span className="sm:hidden">排序</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>对当前页排序</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={sort}
                onValueChange={(value) =>
                  setSort(value as keyof typeof SORT_LABELS)
                }
              >
                {Object.entries(SORT_LABELS).map(([value, label]) => (
                  <DropdownMenuRadioItem key={value} value={value}>
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <div
            role="group"
            aria-label="文档视图"
            className="flex gap-0.5 rounded-lg bg-secondary p-1"
          >
            {(
              [
                { value: 'grid', label: '网格视图', icon: Grid2X2 },
                { value: 'list', label: '列表视图', icon: List },
              ] as const
            ).map((option) => (
              <button
                type="button"
                key={option.value}
                aria-label={option.label}
                aria-pressed={view === option.value}
                className={cn(
                  'flex size-7 items-center justify-center rounded-md text-muted-foreground',
                  view === option.value &&
                    'bg-background text-foreground shadow-sm',
                )}
                onClick={() => changeView(option.value)}
              >
                <option.icon size={15} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {loading ? (
            '正在加载文档…'
          ) : error ? (
            '文档暂时不可用'
          ) : (
            <>
              共 <span className="font-medium text-foreground">{total}</span>{' '}
              篇文档{keyword && <> · 搜索“{keyword}”</>}
            </>
          )}
        </p>
        <form
          className="relative w-full sm:w-[250px]"
          onSubmit={(event) => {
            event.preventDefault();
            setKeyword(keywordInput.trim());
            setPage(1);
          }}
        >
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-3 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="搜索文档标题或文件名"
            placeholder="搜索标题或文件名…"
            className="h-9 pl-9"
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
          />
        </form>
      </div>
      {loading ? (
        <div
          role="status"
          className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3"
          aria-label="正在加载文档"
        >
          <span className="sr-only">正在加载文档…</span>
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="h-64 animate-pulse rounded-xl bg-secondary motion-reduce:animate-none"
            />
          ))}
        </div>
      ) : error ? (
        <RequestFailure
          title="暂时无法加载文档"
          failure={error}
          onRetry={load}
          onRefresh={load}
        />
      ) : visible.length ? (
        <DocumentCollection documents={visible} view={view} />
      ) : (
        <EmptyState
          title={
            keyword || status !== 'ALL' ? '没有匹配的文档' : '从第一份文档开始'
          }
          description={
            keyword || status !== 'ALL'
              ? '试试其他关键词，或切换文档状态。'
              : '上传团队文档，整理并发布后即可用于检索和问答。'
          }
          action={
            <Button
              variant="outline"
              onClick={(event) => {
                dialogTrigger.current = event.currentTarget;
                setUploadOpen(true);
              }}
            >
              <Upload size={15} />
              上传文档
            </Button>
          }
        />
      )}
      <div className="mt-8 flex items-center justify-between gap-3 border-t pt-5 text-xs text-muted-foreground">
        <span>每页 {PAGE_SIZE} 篇</span>
        <div className="flex items-center gap-3">
          <Button
            aria-label="上一页"
            variant="outline"
            size="sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((value) => value - 1)}
          >
            上一页
          </Button>
          <span>
            {page} / {totalPages}
          </span>
          <Button
            aria-label="下一页"
            variant="outline"
            size="sm"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((value) => value + 1)}
          >
            下一页
          </Button>
        </div>
      </div>
      <UploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onClosed={returnDialogFocus}
        onCreated={() => void load()}
      />
      <WebImportDialog
        open={webOpen}
        onOpenChange={setWebOpen}
        onClosed={returnDialogFocus}
        onCreated={() => void load()}
      />
    </div>
  );
}
