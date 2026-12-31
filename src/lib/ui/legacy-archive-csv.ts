/** Basic CSV quoting plus spreadsheet formula neutralization on untrusted strings only. */
export function archiveCsvCell(value: unknown): string {
  if (value == null) return "";
  let s = String(value);
  if (typeof value === "string" && (/^[\s\uFEFF]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s))) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const archiveBool = (value: boolean | null): string => value == null ? "Unknown" : value ? "Yes" : "No";
