// The Neon driver derives its HTTPS and WebSocket endpoints from this hostname.
export function requireNeonUrl(value = "", variable = "DATABASE_URL") {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} must be a Neon Postgres connection string.`);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname.endsWith(".neon.tech")) {
    throw new Error(`${variable} must point to a hosted Neon Postgres endpoint (*.neon.tech).`);
  }
  return value;
}
