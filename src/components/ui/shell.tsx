import type { ReactNode } from "react";

/** Navigation lives in the root layout so it does not remount on every route. */
export function Shell({children, updatedAt}: { current: string | null; children: ReactNode; updatedAt?: string }) {
  return <main className="wrap">
    {updatedAt && <div className="page-render-time" title="Page rendered at; individual quote timestamps can differ">Rendered {updatedAt}</div>}
    {children}
  </main>;
}
