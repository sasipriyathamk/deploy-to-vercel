"use client";

/** Small display-only badges: Dex paid, CTO, and an X handle link. */
export function SocialBadges({
  paid,
  cto,
  twitterUrl,
  className = "",
}: {
  paid?: boolean;
  cto?: boolean;
  twitterUrl?: string | null;
  className?: string;
}) {
  if (!paid && !cto && !twitterUrl) return null;
  return (
    <span className={`sx-badges ${className}`.trim()}>
      {paid ? <span className="ki-chip ki-chip-paid" title="Paid DexScreener profile, ad, boost or community takeover">Dex paid</span> : null}
      {cto ? <span className="ki-chip ki-chip-cto" title="DexScreener community takeover">CTO</span> : null}
      {twitterUrl ? (
        <a className="sx-x" href={twitterUrl} target="_blank" rel="noopener noreferrer" title="X / Twitter" onClick={(e) => e.stopPropagation()} aria-label="X account">
          <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.74l7.726-8.835L1.254 2.25H8.08l4.253 5.622zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
        </a>
      ) : null}
    </span>
  );
}
