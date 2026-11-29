/**
 * Skeleton placeholders for the dispatch board's initial load — product UIs
 * show the shape of the content, not a bare "Loading…" string.
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-sand/70 ${className}`} />;
}

export function DispatchBoardSkeleton() {
  return (
    <div className="dispatch-board" role="status" aria-label="Loading dispatch">
      <div aria-hidden="true">
        <div className="dispatch-head">
          <div><Skeleton className="mb-3 h-3 w-28" /><Skeleton className="h-11 w-60" /></div>
        </div>
        <div className="dispatch-totals">
          {[0, 1, 2, 3].map((cell) => (
            <div key={cell}><Skeleton className="h-3 w-24" /><Skeleton className="mt-3 h-7 w-8" /></div>
          ))}
        </div>
        <div className="dispatch-columns">
          {[0, 1].map((column) => (
            <div key={column} className="board-panel">
              <div className="panel-heading"><Skeleton className="h-5 w-36" /></div>
              <div className="space-y-4 p-5">
                <Skeleton className="h-3 w-20" /><Skeleton className="h-5 w-40" /><Skeleton className="h-3 w-28" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
