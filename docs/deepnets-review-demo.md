# Deepnets Review capture demo

Scope: one operator-selected mint from Keel Review. Public cached report only. No login, credit-consuming refresh, private endpoints, recurring scraping or database writes. Deepnets terms prohibit automated extraction at scale without permission (https://deepnets.ai/terms); obtain permission for a recurring worker or use its documented API.

## Run locally

Install the project's dependencies and Playwright Chromium from the official package. Then run:

```sh
npx playwright install chromium
npx tsc scripts/deepnets-review-demo.ts --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir .deepnets-demo
node .deepnets-demo/scripts/deepnets-review-demo.js HPtB7L65mfTwd4UQEKW3Fo5G1ASijF2iAXQEnDFnBTXh
npx vitest run tests/deepnets-report.test.ts tests/deepnets-capture.test.ts
```

The output is a structured JSON draft, not a saved review. It uses the existing review endpoint payload shape, records source and capture time, and distinguishes the reported analysis age from the capture time. The six-hour age threshold is an illustrative review-quality flag only, not a score rule. A clean provider status is not a safety guarantee. Missing social or liquidity data never becomes a positive value.

The existing Keel endpoint POST /api/deepnets-reviews requires app session or write authorization and is insert-only: an existing review returns 409. A future user-confirmed review UI can submit the draft to this endpoint after checking the token and evidence. Do not submit automatically or replace existing manual reviews.

## Browser observation — December 18

PSTR was an unreviewed active lock, with Keel lock confidence 84 and a stored MC around $73K. Its public Deepnets report was rendered in Chromium without login: Clean, approximately 2h old, 1,005 holders, 4.2% top holder, 27.7% top ten, 4.4% top network across 9 wallets, 99% of $17,636 liquidity locked or burned. No social research was available. CONCENTRIC also rendered its cached report, approximately 2 days old, with no social research.

The browser observation and fixture parsing were verified separately. This workspace does not have a local Playwright Chromium binary; the standalone worker browser launch is not yet verified locally. Tests cover both observed page layouts, missing flagged-supply evidence, wrong mint and incomplete pages.

Next: user-initiated capture from the Review list, staging evidence separately, preview and confirm. Recurring unattended automation is conditional on provider permission, an available Chromium runtime, and a quota policy. No confidence changes, crons, or production deploy are part of this demo.
