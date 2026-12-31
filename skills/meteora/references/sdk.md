# Writing code with the SDKs

Every Meteora SDK takes a `@solana/kit` RPC, reads state with it, and returns instructions. Your
code signs and sends them.

## Set up a project

```bash
npm init -y && npm pkg set type=module
npm install @solana/kit @solana/kit-plugin-rpc @solana/kit-plugin-signer @meteora-ag/dlmm@2.0.2-rc.0
npm install --save-dev tsx typescript @types/node
```

```ts
import { createClient, lamports, type Instruction } from '@solana/kit';
import { solanaRpc } from '@solana/kit-plugin-rpc';
import { signerFromFile } from '@solana/kit-plugin-signer';

const client = await createClient()
  .use(signerFromFile(process.env.KEYPAIR_PATH!))
  .use(
    solanaRpc({
      rpcUrl: process.env.RPC_URL!,
      transactionConfig: { version: 1, priorityFeeLamports: lamports(20_000n) },
    })
  );
export const rpc = client.rpc;
export const wallet = client.payer;

export async function send(instructions: Instruction[]) {
  const { context } = await client.sendTransaction(instructions);
  return context.signature;
}
```

`RPC_URL` has to be a full URL here, such as `https://api.devnet.solana.com`. The short names
`devnet` and `localnet` only work in Studio.

`sendTransaction` simulates to set the compute limits, signs, sends, and waits for the confirmation.
Pass the `TransactionSigner` itself, such as `wallet` or a generated mint, wherever a builder
accepts a signer: it then signs without another step. To check a flow without sending, build the
message and call `rpc.simulateTransaction`.

Get a new wallet with `generateKeyPairSigner(true)` and `writeKeyPairSigner`. Keep keypair files and
RPC URLs in the environment, not in the code.

## Transactions

- **Version 1** is active on mainnet and devnet. A transaction holds 4,096 bytes, 64 accounts and 64
  instructions, and has no lookup tables. Its compute limits and priority fee are part of the
  message, so do not add Compute Budget instructions. The priority fee is the total in lamports.
- **Version 0** is the fallback for a wallet that cannot sign version 1, or for a swap route that
  needs lookup tables. Set `version: 0` in `transactionConfig`, with `microLamportsPerComputeUnit`
  as the priority fee.
- Read transactions with `maxSupportedTransactionVersion: 1`. Lower values fail on a version 1
  transaction.
- Some builders return several lists of instructions. Each list is one transaction. Send them in
  order, and confirm one before you send the next.
- Before you retry, check the signature of the first attempt with `rpc.getSignatureStatuses`. It can
  still land until its blockhash expires.
- For several transactions that have to land together, send a Jito bundle: up to five signed
  transactions, with a tip transfer to a Jito tip account in the last one.
  [`studio/src/core/jito.ts`](https://github.com/MeteoraAg/meteora-invent/blob/main/studio/src/core/jito.ts)
  is a complete example.

## Browser wallets

Use `walletSigner` of `@solana/kit-plugin-wallet` in place of `signerFromFile`. The connected wallet
becomes the payer and the signer, and the hooks for React are in `@solana/kit-plugin-wallet/react`.
Check `connected.supportedTransactionVersions.has(1)` and use a version 0 client when it is false.
The scaffold has both clients in `scaffolds/fun-launch/src/lib/client.ts`.

The RPC URL of a site is public, so restrict its key to the domain. The public mainnet endpoint
refuses requests from browsers.

## Amounts, prices and quotes

- Amounts are `bigint` base units. Convert user input from a string, not through a floating point
  number: `0.1` SOL is `100_000_000n`. The decimals are in the mint.
- Pool prices are quote token per base token, or token Y per token X. Some helpers take the price in
  base units: check the reference of the product.
- Quote right before you build, and derive the minimum output from the quote and the slippage the
  user accepts. Never send a minimum of 0.
- Units of slippage and enum values such as `CollectFeeMode` differ between the SDKs. Import each
  enum from the SDK you call.
- The builders create missing token accounts and wrap and unwrap SOL, unless a reference says
  otherwise.
- Token 2022 mints can charge a transfer fee, which changes what arrives. Pass the fetched mint and
  the current epoch where a quote accepts them.

## Errors

| Message                                                             | Cause and fix                                                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `Attempt to debit an account but found no record of a prior credit` | The wallet has no SOL on this network                                                                 |
| `insufficient funds`                                                | The wallet holds less of the token than the amount                                                    |
| A custom program error                                              | Find its name in the logs, or compare the code with the `*_ERROR__*` constants the SDK exports        |
| `block height exceeded`                                             | The transaction expired. Check the signature, then build and send it again with a higher priority fee |
| Type errors that mention `PublicKey`, `Connection` or `BN`          | The code is written for `@solana/web3.js`. Rewrite it with `address()`, `createClient` and `bigint`   |
