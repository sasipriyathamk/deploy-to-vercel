export function SectionLoading({ label = "Loading section" }: { label?: string }) {
  return <main className="wrap" aria-busy="true" aria-label={label}>
    <div className="page-h"><h1>{label}</h1><p className="dim" role="status">Reading stored Keel data…</p></div>
    <div className="keel-skeleton-grid" aria-hidden>{[0,1,2,3].map(i=><div key={i} className="keel-skeleton"/>)}</div>
    <div className="card keel-skeleton-list" aria-hidden>{[0,1,2,3,4].map(i=><div key={i} className="keel-skeleton"/>)}</div>
  </main>;
}
