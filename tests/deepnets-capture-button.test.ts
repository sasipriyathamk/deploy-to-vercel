import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeepnetsCaptureButton } from "../src/components/ui/deepnets-capture-button";

const token = { mint: "6jLRzB2RFKtyTK9YDxpY7KXkm284e4Eqwce4fqPapump", symbol: "GRIMES", confidence: 88, mc: 55000 };

describe("manual Deepnets capture entry points", () => {
  it("renders a compact accessible icon without mounting the queue or exposing a password field", () => {
    const html = renderToStaticMarkup(createElement(DeepnetsCaptureButton, token));
    expect(html).toContain('aria-label="Fetch Deepnets for GRIMES"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain('type="password"');
  });

  it("renders the same action with a visible label on the token details page", () => {
    const html = renderToStaticMarkup(createElement(DeepnetsCaptureButton, { ...token, labelled: true }));
    expect(html).toContain("<span>Fetch Deepnets</span>");
  });
});
