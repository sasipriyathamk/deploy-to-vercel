# Deepnets Review worker

The Review page now shows up to 50 unreviewed, tracked-wallet-origin active locks with actual market quotes within 30 minutes and MC at least $5,000. Click Capture Deepnets to queue one mint. The existing Keel write passcode is required for the UI and worker. No new Vercel env var or cron is required. The page does not launch Chromium on Vercel.

## Start the worker locally (one requested capture)

On the computer where Chromium can access the Deepnets public page, pull this branch and run from the repo root:

```sh
npm ci
npx playwright install chromium
npx tsc scripts/deepnets-review-worker.ts --target es2022 --module commonjs --esModuleInterop --skipLibCheck --outDir .deepnets-demo
```

Set the existing Keel write passcode in the local environment (do not commit or paste into chat). For macOS/Linux bash:

```sh
read -rsp 'Keel write passcode: ' KEEL_WRITE_PASSCODE; echo
export KEEL_WRITE_PASSCODE
export KEEL_REVIEW_URL=https://deploy-to-vercel-three.vercel.app
node .deepnets-demo/scripts/deepnets-review-worker.js
unset KEEL_WRITE_PASSCODE
```

For a preview, set KEEL_REVIEW_URL to that trusted preview host if it is reachable by the worker and configured with the same write authorization.

The worker checks for one operator-requested job every 30 seconds for up to 15 minutes, opens one public page, returns evidence and exits. It does not click Refresh, Research, login, or payment buttons. On the Review page select a token, enter the same existing passcode, click Capture Deepnets, inspect the returned draft and Confirm and save review. The capture status reads the database every 10 seconds only while a queued/running request is visible, for a maximum of three minutes per polling session. Check status resumes reading. Job leases last three minutes; no automatic retries. A failed job can be requested again manually. Already saved manual reviews cannot be overwritten. Drafts with incomplete required data need the existing manual review workflow.

## Boundaries

Deepnets terms restrict automated extraction at scale without permission (https://deepnets.ai/terms). This is a single-request operator-operated worker; do not schedule it or automate batches without permission. No provider credits are consumed by this code. It is not guaranteed Deepnets has a cached report. The reported analysis age is different from receipt time; old or unknown safety reports require explicit acknowledgment before saving. Social research may be absent. No confidence floors/caps are altered, and there are no new provider calls in Vercel or Neon cron jobs. The migration is applied by Keel's normal build.

Local Playwright Chromium runtime installation and genuine worker-to-production round trip must be verified by the operator; fixture tests verify the queue/lease/save data path.
