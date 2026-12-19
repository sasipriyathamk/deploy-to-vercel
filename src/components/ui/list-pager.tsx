import Link from "next/link";
export function ListPager({page,pages,total,shown,href}: {page:number;pages:number;total:number;shown:number;href:(p:number)=>string}) {
  return <nav className="pager" aria-label="List pagination">
    <span className="dim">{shown} displayed · {total} matches · page {page}/{pages} · sorting applies to this page</span>
    {page>1 && <Link prefetch={false} href={href(page-1)}>Previous</Link>}
    {page<pages && <Link prefetch={false} href={href(page+1)}>Next</Link>}
  </nav>;
}
