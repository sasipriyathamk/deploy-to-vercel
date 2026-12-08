# Deepnets Public Figures

Keel reads the rendered Deepnets Figures directory and its public profile pages with Chromium. It records profile names, linked social accounts, associated token links and explicitly linked Solana wallets. Deepnets wallet attributions are shown with a source link.

Install the browser once:

```sh
npx playwright install chromium
```

Capture the public directory without writing to Keel:

```sh
node scripts/deepnets-figures.mjs /tmp/deepnets-figures.json
```

A partial capture is saved at the same path. Run the command again to resume, or choose a new output file for a fresh capture. The importer requires the number of captured profiles to match the directory count before it sends any batches.

With the Public Figures migration and API deployed, supply the intended Keel origin in `KEEL_FIGURES_IMPORT_URL` and its existing `CRON_SECRET` securely in the shell environment. Run the same command with the captured file path. Each batch can be replayed without duplicating wallets or changing their tracking settings.

New figure wallets appear in Wallets with tracking off. Use **Enable tracking** or **Disable tracking** from either screen with the existing Keel write passcode. The action updates both the wallet poller and the Wallet Follow scanner. Conflicting Deepnets labels are shown on the figure and wallet rows. The toggle permits disabling a shared address and blocks enabling it while the conflict exists.
