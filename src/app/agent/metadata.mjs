const hosts = new Set(["cdn.dexscreener.com", "assets.geckoterminal.com", "ipfs.io", "static.datapi.jup.ag"]);

export function imageMap(rows) {
  const images = {};
  for (const {mint, image_url} of rows) {
    if (!image_url || !URL.canParse(image_url)) continue;
    const url = new URL(image_url);
    if (url.host === "cdn.dexscreener.com" && url.pathname.startsWith("/cms/images/")) {
      url.searchParams.set("width", "64");
      url.searchParams.set("height", "64");
    }
    if (url.protocol === "https:" && hosts.has(url.host) && !url.username && !url.password)
      images[mint] = url.href;
  }
  return images;
}

export const cash = n => Number.isFinite(n)
  ? (n < 0 ? "−" : n > 0 ? "+" : "") + "$" + Math.abs(n).toFixed(2)
  : "—";
