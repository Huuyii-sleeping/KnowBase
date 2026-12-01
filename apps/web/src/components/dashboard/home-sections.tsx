import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  FileSearch,
  FolderPlus,
  MessageSquareText,
  Network,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BgFolderVector } from './folder-artwork';

const resources = [
  {
    title: '混合检索',
    description: '从关键词到语义，查找已发布知识。',
    icon: Search,
    to: '/search',
    tint: 'violet',
  },
  {
    title: '知识图谱',
    description: '探索实体之间的关系与原文来源。',
    icon: Network,
    to: '/graph',
    tint: 'blue',
  },
] as const;
const guide = [
  {
    title: '添加知识',
    text: '上传文件或导入网页，保存到文档库。',
    icon: FolderPlus,
    to: '/documents',
    color: 'violet',
  },
  {
    title: '检查正文',
    text: '检查解析内容，补充信息后提交审核。',
    icon: FileSearch,
    to: '/documents',
    color: 'peach',
  },
  {
    title: '发布共享',
    text: '审核通过后，知识可用于检索与问答。',
    icon: BookOpen,
    to: '/documents',
    color: 'blue',
  },
  {
    title: '开始提问',
    text: '用自然语言提问，随时回看答案来源。',
    icon: MessageSquareText,
    to: '/ask',
    color: 'green',
  },
] as const;

export function DashboardGuide() {
  const [guideVisible, setGuideVisible] = useState(true);
  return (
    <>
      {' '}
      {guideVisible && (
        <section aria-label="知识使用指南">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">让知识真正用起来</h2>
              <p className="mt-1.5 text-xs leading-6 text-muted-foreground">
                从一份文档，到一次有据可依的回答。
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="rounded-full"
              onClick={() => setGuideVisible(false)}
              aria-label="收起使用指南"
            >
              收起指南
              <X size={13} />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {guide.map((step, index) => (
              <Link key={step.title} to={step.to} className="group min-w-0">
                <div
                  className={`dashboard-guide-art guide-${step.color}`}
                  aria-hidden="true"
                >
                  <div className="guide-paper">
                    <step.icon size={29} strokeWidth={1.3} />
                    <span />
                    <span />
                  </div>
                  <span className="guide-step">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                </div>
                <h3 className="mt-3 text-[13px] font-medium group-hover:text-violet-600">
                  {step.title}
                </h3>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  {step.text}
                </p>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export function DashboardResources() {
  return (
    <section>
      <h2 className="mb-5 text-lg font-semibold">探索知识</h2>
      <div className="grid grid-cols-2 gap-4">
        {resources.map((resource) => (
          <Link to={resource.to} key={resource.to} className="group min-w-0">
            <div className={`dashboard-resource-art resource-${resource.tint}`}>
              <div className="relative size-20 transition-transform duration-200 group-hover:-translate-y-1 group-hover:rotate-2">
                <BgFolderVector className="absolute inset-0 size-full" />
                <resource.icon
                  className="absolute bottom-4 left-7 size-6 text-white"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </div>
            </div>
            <h3 className="mt-3 text-[13px] font-medium">{resource.title}</h3>
            <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
              {resource.description}
            </p>
          </Link>
        ))}
      </div>
    </section>
  );
}
