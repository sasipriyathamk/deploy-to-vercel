export function pageWindow<T>(rows: readonly T[], requested: unknown, size = 50) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const n = Number(requested ?? 1);
  const page = Number.isSafeInteger(n) ? Math.min(pages, Math.max(1, n)) : 1;
  return { page, pages, total: rows.length, rows: rows.slice((page - 1) * size, page * size) };
}
