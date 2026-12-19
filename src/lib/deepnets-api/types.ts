export const DEEPNETS_ENDPOINTS = {
  "token-safety": "Token safety",
  "token-safety-history": "Safety history",
  "social-research": "Social research",
  "holder-graph": "Holder funding graph",
} as const;
export type DeepnetsEndpoint = keyof typeof DEEPNETS_ENDPOINTS;
export function isDeepnetsEndpoint(value: unknown): value is DeepnetsEndpoint {
  return typeof value === "string" && Object.hasOwn(DEEPNETS_ENDPOINTS, value);
}
export const DEEPNETS_PRICE_USDC = 0.01;
export const DEEPNETS_DAILY_LIMIT = 100;
export const DEEPNETS_CACHE_MINUTES = 30;
export type DeepnetsApiReport = {
  endpoint: DeepnetsEndpoint;
  fetchedAt: string;
  payload: unknown;
};
