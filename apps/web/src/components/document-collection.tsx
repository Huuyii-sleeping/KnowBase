import {
  FileText,
  Image,
  Globe2,
  ArrowUpRight,
  CalendarDays,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { DocumentMeta } from '@/lib/api';
import { ParseBadge, StatusBadge } from '@/components/status-badges';
import { FileSymbol } from '@/components/file-symbol';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatBytes, formatRelative } from '@/lib/format';

function DocumentCover({ document }: { document: DocumentMeta }) {
  const extension = document.fileName.split('.').pop()?.toUpperCase() || 'DOC';
  const isImage = ['PNG', 'JPG', 'JPEG', 'WEBP'].includes(extension);
  const isWeb = ['HTML', 'HTM'].includes(extension);
  const type = isImage
    ? 'image'
    : isWeb
      ? 'web'
      : ['XLSX', 'XLS'].includes(extension)
        ? 'sheet'
        : ['PPT', 'PPTX'].includes(extension)
          ? 'slides'
          : 'text';
  const CoverIcon = isImage ? Image : isWeb ? Globe2 : FileText;
  return (
    <div className={`document-cover cover-${type}`} aria-hidden="true">
      <span className="cover-format">{extension}</span>
      <div className="document-cover-paper">
        <CoverIcon size={25} strokeWidth={1.25} />
        <span />
        <span />
        <span />
      </div>
      <span className="cover-corner">KnowBase</span>
    </div>
  );
}

export function DocumentCollection({
  documents,
  view,
}: {
  documents: DocumentMeta[];
  view: 'grid' | 'list';
}) {
  if (view === 'list')
    return (
      <div className="overflow-x-auto rounded-xl border">
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[38%]">标题</TableHead>
              <TableHead>分类 / 标签</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>解析</TableHead>
              <TableHead className="text-right">更新时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {documents.map((doc) => (
              <TableRow key={doc.id} className="group">
                <TableCell>
                  <div className="flex items-center gap-3">
                    <FileSymbol fileName={doc.fileName} />
                    <div className="min-w-0">
                      <Link
                        to={`/documents/${doc.id}`}
                        className="line-clamp-2 text-[13px] font-medium group-hover:text-primary hover:underline"
                      >
                        {doc.title}
                      </Link>
                      <p className="mt-1.5 text-[11px] text-muted-foreground">
                        {formatBytes(doc.fileSize)} · v{doc.version}
                      </p>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <p className="text-xs text-muted-foreground">
                    {doc.category || '未分类'}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {doc.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </TableCell>
                <TableCell>
                  <StatusBadge status={doc.status} />
                </TableCell>
                <TableCell>
                  <ParseBadge status={doc.parseStatus} />
                </TableCell>
                <TableCell className="text-right text-xs text-muted-foreground">
                  {formatRelative(doc.updatedAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  return (
    <section
      aria-label="文档网格"
      className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
    >
      {documents.map((doc) => (
        <article key={doc.id} className="document-card group min-w-0">
          <Link
            to={`/documents/${doc.id}`}
            aria-label={`查看 ${doc.title}`}
            className="block rounded-xl"
          >
            <DocumentCover document={doc} />
          </Link>
          <div className="mt-3.5 flex items-start justify-between gap-2">
            <Link
              to={`/documents/${doc.id}`}
              className="line-clamp-2 text-[13px] font-medium leading-6 hover:underline"
            >
              {doc.title}
            </Link>
            <ArrowUpRight
              size={15}
              className="mt-1 shrink-0 text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            {doc.category || '未分类'} · {formatBytes(doc.fileSize)} · v
            {doc.version}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <StatusBadge status={doc.status} />
            <ParseBadge status={doc.parseStatus} />
          </div>
          <div className="mt-3 flex items-center gap-1.5 border-t border-border/70 pt-3 text-[10px] text-muted-foreground">
            <CalendarDays size={12} aria-hidden="true" />
            <span>更新于 {formatRelative(doc.updatedAt)}</span>
            <span className="ml-auto truncate pl-2">
              {doc.team || '团队知识'}
            </span>
          </div>
        </article>
      ))}
    </section>
  );
}
