import type { SVGProps } from 'react';
import {
  BookOpen,
  Files,
  Sparkles,
  Search,
  Network,
  ClipboardCheck,
  Upload,
  ArrowRight,
  ChevronRight,
  Menu,
  X,
  LogOut,
  Plus,
  Minus,
  Scan,
  Maximize2,
  FileText,
} from 'lucide-react';

const icons = {
  book: BookOpen,
  files: Files,
  spark: Sparkles,
  search: Search,
  graph: Network,
  check: ClipboardCheck,
  upload: Upload,
  arrow: ArrowRight,
  chevron: ChevronRight,
  menu: Menu,
  close: X,
  logout: LogOut,
  plus: Plus,
  minus: Minus,
  fit: Scan,
  expand: Maximize2,
  file: FileText,
} as const;
export type IconName = keyof typeof icons;

export function Icon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: IconName }) {
  const Component = icons[name];
  return (
    <Component
      width={20}
      height={20}
      strokeWidth={1.7}
      aria-hidden="true"
      {...props}
    />
  );
}
