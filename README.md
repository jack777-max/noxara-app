# Noxara

Noxara is a Solana launchpad app for noxasol.fun. Platform token ticker is $NOXA, coming soon with no official contract address announced. Creators pick a vanity mint address, launch through Meteora DBC or pump.fun, and set a manual Fee Autopilot split for creator fees.

Buckets are creator, buyback burn, holder rewards, treasury, and team. Any bucket can be 0%. Creator can take 100%.

## Run locally

```bash
cd ~/workspace/noxara-app
npm install
npm run dev
```

Build and builder tests:

```bash
npm run build
npm run test:builders
```

## Wallet and vanity CA

Wallet connect uses an All Wallets modal with local wallet logos, search, detected wallet first, injected providers, and Wallet Standard wallets. Phantom, Solflare, Bitget Wallet, TokenPocket, Ave.ai, Backpack, OKX Wallet, Trust Wallet, Coinbase Wallet, MetaMask, and more are listed. Real approval inside each wallet app still needs device testing.

Vanity search runs in the browser. Prefix, suffix, or prefix plus suffix are supported. The UI shows difficulty, expected attempts using a simple 58 to the power of total vanity characters estimate, and checked address count. The mint keypair is kept only in tab memory, never displayed, never sent to a server, and co-signs deploy.

## Routes and fees

### Meteora DBC

SDK: `@meteora-ag/dynamic-bonding-curve-sdk@2.0.0`.

If `VITE_METEORA_DBC_CONFIG` is empty, the app builds two transactions with `client.partner.createConfigAndPoolWithFirstBuy`:

1. Create the Noxara DBC config. Wallet and generated config keypair sign.
2. Create the pool, with optional first buy. Wallet and vanity mint sign.

If `VITE_METEORA_DBC_CONFIG` is set, the app uses `client.creator.createPoolWithFirstBuy` with that config.

Exact config parameters in `src/lib/deploy.ts`:

- Token type SPL, base decimals 6, quote decimals 9, supply 1,000,000,000, leftover 0.
- Curve built with `buildCurveWithMarketCap`, initial market cap 30 SOL, migration market cap 500 SOL.
- Base fee scheduler linear, starting fee 300 bps, ending fee 300 bps, periods 0, duration 0.
- Dynamic fee disabled, so trader fee stays 3% on the curve.
- Collect fee mode quote token.
- `creatorTradingFeePercentage: 87`.
- Fee math: trader pays 3%. Meteora protocol keeps 20% of the fee, which is 0.6% of volume. Remaining fee is 2.4% of volume. Creator gets 87% of remaining, which is 2.088% of volume. Partner fee claimer gets 13% of remaining, which is 0.312% of volume.
- Pool creation fee 0.
- Migration to DAMM v2, customizable migrated pool fee, pool fee 300 bps, dynamic fee disabled, collect quote token.
- Migration fee 0%.
- Liquidity distribution after graduation: creator permanent locked 96%, partner permanent locked 4%, unlocked creator 0%, unlocked partner 0%.
- Locked vesting all zero.
- Activation type slot.
- Fee claimer is `VITE_NOXARA_FEE_CLAIMER` if set, otherwise Ahmad platform fee wallet on Solana, not a token CA: `HW276Eu766oxVswfKYHJzuqYD9HTHc4LE3KBU417ARxE`.
- Leftover receiver is the connected deployer.
- Optional first buy uses `firstBuyParam.buyAmount` in lamports and `minimumAmountOut: 1`. This is a first buy in the same pool creation transaction. Review slippage policy before production marketing.

Simulation runs before signing. When config and pool are created in one flow, the pool transaction cannot fully simulate until the config transaction is confirmed on chain. The app reports that honestly, then simulates again inside deploy before wallet signing each transaction. The dependent pool transaction may still need the confirmed config account before its simulation can pass.

### pump.fun

SDK: `@pump-fun/pump-sdk`.

No initial buy uses `PUMP_SDK.createV2Instruction`.

Initial buy uses `OnlinePumpSdk.fetchGlobal`, `fetchFeeConfig`, `getBuyTokenAmountFromSolAmount`, and `PUMP_SDK.createV2AndBuyInstructions`.

Trader fee on the curve is 1.25%. Creator fee is 0.3% of volume.

Fee sharing is wired with `createFeeSharingConfig` and `updateFeeShares` when the split sends money beyond only the creator. Direct shareholders supported now are creator, treasury wallet, team wallet, and a Noxara vault public key from `VITE_NOXARA_VAULT` for combined buyback burn plus holder rewards.

If buyback burn or holder rewards are above 0 and `VITE_NOXARA_VAULT` is empty, pump.fun deploy stops with a clear error. Set those buckets to 0 for direct creator, treasury, and team sharing, or deploy the vault first.

## Metadata

Manual metadata URI always works.

Image upload uses `api/metadata.ts`, a Vercel Edge endpoint. It reads `PINATA_JWT` from server env only. Never put the Pinata JWT in frontend env and never prefix it with `VITE_`.

To enable upload on Vercel, Ahmad must add this env var in Vercel project settings:

```text
PINATA_JWT=<pinata jwt>
```

Upload is not claimed live until that env var exists and a real upload is tested on the deployed domain.

Optional browser env vars:

```text
VITE_SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
VITE_METEORA_DBC_CONFIG=
VITE_NOXARA_FEE_CLAIMER=
VITE_NOXARA_VAULT=
```

Use a dedicated RPC for production.

## Fee Autopilot status and architecture

What is real now:

- Deployer manually sets split percentages in the UI. Total must be 100%.
- Split, wallets, route, mint, token data, and initial buy are saved in the downloadable launch manifest.
- pump.fun fee sharing can route creator fees to creator, treasury, team, and vault shareholders.
- Meteora config routes creator fee to pool creator and partner fee to fee claimer.
- Anchor vault foundation exists in `program/noxara-vault`.

What is not live yet:

- Full automatic execution of buyback burn and holder rewards.
- Keeper service that claims fees, distributes buckets, swaps buyback, burns tokens, snapshots holders, and pays rewards.
- Vault program deployment. No mainnet deploy was done. No Ahmad funds were used.

Vault design:

1. One vault config PDA per mint and creator, seeds `noxara-vault`, mint, creator.
2. Config stores creator, mint, treasury, team, keeper, split bps, total distributed, bump.
3. Creator fees are directed to the vault where the route supports it. On pump.fun, vault is a fee sharing shareholder. On Meteora, production should set fee claimer and creator claim flow so claimable fees land in, or are claimed to, the vault. This needs a tested claim authority design before production.
4. Keeper periodically claims route fees into the vault.
5. Keeper calls `distribute(amount)`. Program pays creator, treasury, and team buckets directly. Buyback burn and holder reward buckets remain in the PDA.
6. Keeper then executes buyback swap on the route or DEX, burns bought tokens, records tx signatures, snapshots holders, and pays holder rewards pro rata with dust and minimum payout rules.
7. Every keeper action must be idempotent, simulated before broadcast, and logged with mint, amount, bucket, signature, and error state.

Anchor program foundation:

- `initialize(split, treasury, team, keeper)`
- `update_split(split)` by creator
- `distribute(amount_lamports)` by keeper
- Split validation totals 10,000 bps.
- Program id is still placeholder `11111111111111111111111111111111`. Run `anchor keys sync` after installing Anchor and Solana tooling, then replace ids before any deploy.

This machine did not have Anchor, Cargo, Rust, or Solana CLI during the build, so the Rust program was written but not compiled or locally tested here.

## Safety

- No secret is committed.
- No mainnet transaction was sent during development.
- Simulation runs before signing.
- Mint secret stays in browser tab memory only.
- Do not ask users for seed phrases or private keys.
