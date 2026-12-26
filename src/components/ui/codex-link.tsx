export function CodexLink({ mint }: { mint: string }) {
  return (
    <a
      href={`https://scan.codex.io/sol/address/${encodeURIComponent(mint)}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Open on Codex.io"
      title="Open on Codex.io"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 28,
        minHeight: 28,
      }}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M20 7 12 2 3 7v10l9 5 8-5M16 9l-4-2-5 3v4l5 3 4-2" />
      </svg>
    </a>
  );
}
