import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { TokenLinks } from "@/components/ui/bits";

test("token detail and dashboard use the same accessible external links", () => {
  const mint = "JBfA7XS64uQ2dxY2MqMCCFSgsyoAnwBtPkFnSZ8Bpump";
  const html = renderToStaticMarkup(createElement(TokenLinks, { mint }));
  expect(html.match(/<a /g)).toHaveLength(3);
  expect(html).toContain(`href="https://scan.codex.io/sol/address/${mint}"`);
  expect(html).toMatch(/aria-label="Open on Codex.io".*<svg.*GMGN.*Deepnets/);
  expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(3);
  const page = readFileSync("src/app/tokens/[mint]/page.tsx", "utf8");
  expect(page).toContain('<span className="ext"><TokenLinks mint={t.mint} /></span>');
});
