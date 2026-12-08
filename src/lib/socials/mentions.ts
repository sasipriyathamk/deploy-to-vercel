export const PLATFORM_LABELS = { reddit: "Reddit", youtube: "YouTube", tiktok: "TikTok" } as const;
export type Platform = keyof typeof PLATFORM_LABELS;
export type Mention = {
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  confirmed: boolean;
};

export type MentionSources = Partial<Record<Platform, { checkedAt: string; items: Mention[] }>>;
export type MentionSummary = { checked: boolean; confirmed: number; possible: number };

export function summarizeMentions(sources: MentionSources): MentionSummary {
  const items = Object.values(sources).flatMap((source) => source.items);
  const confirmed = items.filter((item) => item.confirmed).length;
  return { checked: Object.keys(sources).length > 0, confirmed, possible: items.length - confirmed };
}

export function httpsLink(raw: string | null | undefined): URL | null {
  try {
    const url = new URL(raw ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
