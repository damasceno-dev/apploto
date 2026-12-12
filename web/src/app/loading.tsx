import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';

// A cold route before its screen renders: shaped like the page it replaces (header with title and
// context line, then a summary and rows), announced once as **Carregando…**.
export default function Loading() {
  return (
    <LoadingRegion
      loading
      label="Carregando…"
      className="mx-auto block max-w-content-max px-page-inline-compact py-page-block-start medium:px-page-inline-wide"
      skeleton={
        <div className="flex flex-col gap-stack-lg">
          <div className="flex flex-col gap-stack-sm border-b border-border-default pb-stack-md">
            <Skeleton className="h-size-control-height w-[14em] max-w-full" />
            <Skeleton className="w-[22em] max-w-full" />
          </div>
          <Skeleton className="h-size-control-height w-full" />
          <div className="flex flex-col gap-stack-sm">
            {[0, 1, 2, 3, 4].map((index) => (
              <Skeleton key={index} className="w-full" />
            ))}
          </div>
        </div>
      }
    />
  );
}
