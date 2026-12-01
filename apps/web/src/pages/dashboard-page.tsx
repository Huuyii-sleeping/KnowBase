import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  FolderPlus,
  Globe2,
  MessageSquareText,
} from 'lucide-react';
import { documentsApi, type DocumentMeta } from '@/lib/api';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';
import { RequestFailure } from '@/components/request-failure';
import { UploadDialog } from '@/components/upload-dialog';
import { WebImportDialog } from '@/components/web-import-dialog';
import { FileSymbol } from '@/components/file-symbol';
import { StatusBadge } from '@/components/status-badges';
import { Button } from '@/components/ui/button';
import {
  DashboardGuide,
  DashboardResources,
} from '@/components/dashboard/home-sections';
import { formatRelative } from '@/lib/format';

// The supplied dashboard-content action cards, dismissible tips and resource/recent
// split are retained; every destination and document comes from KnowBase.
export function DashboardPage() {
  const dialogTrigger = useRef<HTMLButtonElement | null>(null);
  const returnDialogFocus = () => {
    if (dialogTrigger.current?.isConnected) dialogTrigger.current.focus();
  };
  const [items, setItems] = useState<DocumentMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<RequestFailureInfo | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      const result = await documentsApi.list({ page: 1, pageSize: 4 });
      setItems(result.items);
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="mx-auto max-w-6xl space-y-9 lg:space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mb-2 text-xs text-muted-foreground">
            你的团队知识，从这里开始
          </p>
          <h1 className="text-[27px] font-semibold tracking-tight">
            欢迎回到工作台
          </h1>
        </div>
        <Link to="/documents" className="dashboard-text-link">
          打开文档库
          <ArrowUpRight size={15} aria-hidden="true" />
        </Link>
      </div>
      <section aria-label="快捷操作" className="grid gap-4 md:grid-cols-3">
        <button
          type="button"
          className="dashboard-action-card group"
          onClick={(event) => {
            dialogTrigger.current = event.currentTarget;
            setUploadOpen(true);
          }}
        >
          <span className="dashboard-action-icon action-wave">
            <FolderPlus size={23} strokeWidth={1.6} />
          </span>
          <span className="mt-6 flex items-center justify-between font-medium">
            上传文档
            <ArrowUpRight
              size={17}
              className="text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
          <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
            把文件变成团队可复用的知识
          </span>
        </button>
        <button
          type="button"
          className="dashboard-action-card group"
          onClick={(event) => {
            dialogTrigger.current = event.currentTarget;
            setWebOpen(true);
          }}
        >
          <span className="dashboard-action-icon action-mesh">
            <Globe2 size={23} strokeWidth={1.6} />
          </span>
          <span className="mt-6 flex items-center justify-between font-medium">
            导入网页
            <ArrowUpRight
              size={17}
              className="text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
          <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
            收藏有价值的文章、资料与页面
          </span>
        </button>
        <Link to="/ask" className="dashboard-action-card group">
          <span className="dashboard-action-icon action-sky">
            <MessageSquareText size={23} strokeWidth={1.6} />
          </span>
          <span className="mt-6 flex items-center justify-between font-medium">
            向知识库提问
            <ArrowUpRight
              size={17}
              className="text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
          <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
            找到答案，也找到答案背后的依据
          </span>
        </Link>
      </section>
      <DashboardGuide />
      <div className="grid gap-9 xl:grid-cols-[0.9fr_1.1fr]">
        <DashboardResources />
        <section aria-label="最近添加的文档">
          <div className="mb-5 flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">最近添加</h2>
            <Link to="/documents" className="dashboard-text-link text-xs">
              查看全部
              <ArrowRight size={14} />
            </Link>
          </div>
          {loading ? (
            <div
              role="status"
              className="rounded-xl bg-secondary px-5 py-12 text-center text-xs text-muted-foreground"
            >
              正在加载最近文档…
            </div>
          ) : failure ? (
            <RequestFailure
              title="暂时无法加载最近文档"
              failure={failure}
              onRetry={load}
              onRefresh={load}
            />
          ) : items.length ? (
            <div className="space-y-2">
              {items.map((doc) => (
                <Link
                  key={doc.id}
                  to={`/documents/${doc.id}`}
                  className="flex items-center gap-3 rounded-xl bg-secondary/70 px-4 py-3.5 transition-colors hover:bg-accent"
                >
                  <FileSymbol fileName={doc.fileName} />
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-[13px] font-medium">
                      {doc.title}
                    </h3>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      {doc.category || '未分类'}
                      <span className="mx-2">·</span>
                      {formatRelative(doc.createdAt)}
                    </p>
                  </div>
                  <StatusBadge status={doc.status} />
                  <ArrowUpRight
                    size={16}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed bg-secondary/40 px-6 py-10 text-center">
              <BookOpen
                size={26}
                className="mx-auto mb-3 text-muted-foreground"
                aria-hidden="true"
              />
              <p className="text-sm font-medium">从第一份文档开始</p>
              <p className="mb-4 mt-2 text-xs text-muted-foreground">
                团队的知识积累，会在这里慢慢生长。
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={(event) => {
                  dialogTrigger.current = event.currentTarget;
                  setUploadOpen(true);
                }}
              >
                上传第一份文档
              </Button>
            </div>
          )}
        </section>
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
