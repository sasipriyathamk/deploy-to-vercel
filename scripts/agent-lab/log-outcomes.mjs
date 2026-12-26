// Offline snapshot, using the same inputs as run-replay. Never query Neon or providers.
import { readFileSync } from "node:fs";
import { withJournal } from "./journal.mjs";
import { rejectedOutcomes } from "./outcomes.mjs";

const [episodes, cycles, cutoff] = process.argv.slice(2);
if (!episodes || !cycles || !cutoff?.endsWith("Z") || !Number.isFinite(Date.parse(cutoff))) {
  throw new Error("Usage: node log-outcomes.mjs episodes.json cycles.json YYYY-MM-DDTHH:mm:ssZ");
}
const read = path => JSON.parse(readFileSync(path, "utf8"));
const asOf = Date.parse(cutoff);
const available = read(cycles).filter(cycle => {
  const logged = Date.parse(cycle.ran_at);
  if (!Number.isFinite(logged)) throw new Error("Invalid cycle timestamp");
  return logged <= asOf;
});
const { copy, unmatched } = withJournal(read(episodes), available);
console.log(JSON.stringify({
  ...rejectedOutcomes({ episodes: copy.episodes, asOf }),
  unmatched: unmatched.length,
}, null, 2));
