import { cn } from '@/lib/cn';

function Skeleton({ className }: { className: string }) {
  return <div className={cn('animate-pulse rounded-[9px] bg-paper-deep', className)} />;
}

export function PageSkeleton() {
  return (
    <div className="pt-2" aria-label="正在加载管理台数据" aria-busy="true">
      <Skeleton className="h-2.5 w-[150px]" />
      <Skeleton className="mt-4 h-12 w-[min(560px,77%)] rounded-xl" />
      <Skeleton className="mt-4 h-[15px] w-[min(650px,91%)]" />
      <div className="mt-9 grid grid-cols-2 gap-3.5 xl:grid-cols-4">
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
        <Skeleton className="h-40 rounded-[18px]" />
      </div>
      <Skeleton className="mt-5 h-[310px] rounded-[20px]" />
    </div>
  );
}
