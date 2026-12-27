// Journal pages can be partial. Never associate an exit by symbol or mint alone.
export function lockTrail(events, row) {
  const sameMint = events.filter(e => e.mint === row.mint);
  const checks = sameMint.filter(e =>
    e.kind !== "Exit" && e.facts?.lockId != null && String(e.facts.lockId) === row.id
  ).sort((a,b) => a.at - b.at);
  const entry = checks.find(e => e.kind === "Open");
  const exit = entry && Number.isFinite(entry.at) && sameMint.find(e =>
    e.kind === "Exit" && e.openedAt === entry.at && e.at >= entry.at
  );
  return { checks, exit: exit || null };
}
