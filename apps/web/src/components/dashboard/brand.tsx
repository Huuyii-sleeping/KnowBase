import { Layers } from 'lucide-react';
import { cn } from '@/lib/utils';

export function DashboardBrand({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={cn(
        'dashboard-brand flex items-center gap-2.5',
        compact && 'justify-center',
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <Layers size={19} strokeWidth={1.8} aria-hidden="true" />
      </span>
      {!compact && (
        <span className="text-[23px] font-semibold tracking-[-1px]">
          knowbase<span className="text-primary">.</span>
        </span>
      )}
    </span>
  );
}
