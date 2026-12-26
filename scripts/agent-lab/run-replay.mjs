import { rejectedOutcomes } from "./outcomes.mjs";
import { withJournal } from "./journal.mjs";
import { readFileSync } from "node:fs";
import { replay, compare, sniperReport } from "./replay.mjs";

const path = process.argv[2] || new URL("./phase0.json", import.meta.url);
const input = JSON.parse(readFileSync(path, "utf8"));
const { copy, unmatched } = withJournal(
  input,
  process.argv[4] ? JSON.parse(readFileSync(process.argv[4], "utf8")) : [],
);
const report = replay(copy, { slipBps: Number(process.argv[3] ?? 0) });
console.log(
  JSON.stringify(
    {
      ...report,
      unmatched,
      sniper: sniperReport(copy, Number(process.argv[3] ?? 100)),
      rejected: rejectedOutcomes(copy),
      variants: compare(copy, Number(process.argv[3] ?? 100)),
    },
    null,
    2,
  ),
);
