import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { Broker, equity } from "./broker.mjs";
import { order, t } from "./fixtures.mjs";
import { replay } from "./replay.mjs";

const data = replay(JSON.parse(readFileSync(new URL("./phase0.json", import.meta.url))));
const page = readFileSync(new URL("./review.html", import.meta.url), "utf8");
const commands = [];
for (const [i, id] of ["DELTA", "RIDGE", "COVE"].entries()) {
  const at = t + i * 300000;
  const x = order(id, at);
  commands.push(x.intent, x.fill);
  if (i < 2) {
    commands.push({ ...x.tick(at + 120000, 0.73), sell: null }, x.exit(at + 240000, 10000000));
  }
}
function snapshot(book, step) {
  const { books, digest } = book.snapshot();
  return {
    step,
    digest,
    count: commands.length,
    books: books.map((b) => ({ ...b, equity: equity(b) })),
  };
}
const [mode, path] = process.argv.slice(2);
if (mode === "export") {
  const book = new Broker();
  const frames = [snapshot(book, 0)];
  for (const c of commands) {
    book.submit(c);
    frames.push(snapshot(book, frames.length));
  }
  book.close();
  writeFileSync(path, page.replace("/*DATA*/null", JSON.stringify({ frames, rows: data.rows })));
} else if (mode === "apply") {
  // Reads one offline command stream from stdin. Keep sandbox and demo books separate.
  if (!path?.endsWith(".paper.sqlite")) throw Error("Supply a local .paper.sqlite file");
  const book = new Broker(path, process.argv[4] ? JSON.parse(process.argv[4]) : undefined);
  for (const c of JSON.parse(readFileSync(0, "utf8"))) book.submit(c);
  console.log(JSON.stringify(book.snapshot(), null, 2));
  book.close();
} else if (mode === "serve") {
  mkdirSync(".data", { recursive: true });
  const book = new Broker(".data/keel-demo.paper.sqlite");
  let step = book.history().filter((x) => commands.some((c) => c.id === x.id)).length;
  const token = randomBytes(32).toString("hex");
  const server = createServer((req, res) => {
    const send = (status, payload, type = "application/json") => {
      res.writeHead(status, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy":
          "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      res.end(type === "application/json" ? JSON.stringify(payload) : payload);
    };
    const host = "127.0.0.1:" + server.address().port;
    if (req.headers.host !== host) return send(403, {});
    if (req.method === "GET" && req.url === "/") return send(200, page, "text/html");
    if (req.headers.authorization !== "Bearer " + token) return send(401, {});
    try {
      if (req.method === "POST") {
        if (
          req.headers.origin !== "http://" + host ||
          req.headers["if-match"] !== book.snapshot().digest
        )
          return send(409, {});
        const kind = req.url.slice(1);
        if (kind === "NEXT" && step < commands.length) {
          book.submit(commands[step]);
          step++;
        } else if (["PAUSE", "FLATTEN", "RESUME"].includes(kind)) {
          book.submit({
            id: randomUUID(),
            kind,
            at: book.snapshot().books[0].last || t,
            ack: kind === "RESUME",
          });
        } else return send(400, {});
      } else if (req.method !== "GET" || req.url !== "/state") return send(404, {});
      send(200, { ...snapshot(book, step), rows: data.rows });
    } catch {
      send(409, { error: "Check journal integrity or reload the current snapshot." });
    }
  });
  server.listen(0, "127.0.0.1", () =>
    console.log("http://127.0.0.1:" + server.address().port + "/#" + token),
  );
} else throw Error("Use export, apply or serve");
