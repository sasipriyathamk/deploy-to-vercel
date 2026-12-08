import tls from "node:tls";
import { parseIntoClientConfig } from "pg-connection-string";

/** @param {string} connectionString */
export function postgresConfig(connectionString, customCa = process.env.DATABASE_CA_CERT) {
  const url = new URL(connectionString);
  if (["prefer", "require", "verify-ca"].includes(url.searchParams.get("sslmode"))) {
    url.searchParams.set("sslmode", "verify-full");
  }
  const config = parseIntoClientConfig(url.toString());
  const local = ["localhost", "127.0.0.1", "::1"].includes(config.host) || config.host?.startsWith("/");
  if (local && !config.ssl && !customCa?.trim()) return config;

  const options = typeof config.ssl === "object" ? config.ssl : {};
  const ca = customCa?.trim().replace(/\\n/g, "\n") || options.ca;
  // Hosted build images may install their issuing CA in the OS store.
  const trust = ca || (typeof tls.getCACertificates === "function"
    ? [...new Set([...tls.getCACertificates("default"), ...tls.getCACertificates("system")])]
    : undefined);
  config.ssl = { ...options, ca: trust, rejectUnauthorized: true };
  return config;
}
