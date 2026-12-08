import type { TokenSocialRow } from "@/lib/socials/store";
import { httpsLink } from "@/lib/socials/mentions";

export function TokenSocialLinks({ social }: { social?: TokenSocialRow | null }) {
  const links = [
    { label: "X", url: httpsLink(social?.twitterUrl) },
    { label: "Telegram", url: httpsLink(social?.telegram) },
    { label: "Website", url: httpsLink(social?.website) },
  ].filter(({ url }) => url);
  if (!links.length) return null;
  return (
    <span className="token-social-links" aria-label="Project socials">
      {links.map(({ label, url }) => <a key={label} href={url!.href} target="_blank" rel="noopener noreferrer">{label}</a>)}
    </span>
  );
}
