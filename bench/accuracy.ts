// Does the quote match what the program would really do? Builds the actual swap and runs it through
// simulateTransaction with signature checks off. Read-only: nothing is signed or sent, and the "funder"
// is just an existing holder whose balance makes the simulation valid.
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ClmmInstrument } from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import { createRaydiumClmmQuoteProvider, type RaydiumClmmQuoteProvider } from "../src/index.js";
import { benchConfig, instrumentedConnection, numberArg, percentiles, round, rpcHost, sleep, writeResult } from "./lib.js";

const { rpcUrl, poolIds, inputMint, outputMint } = benchConfig();
const rounds = numberArg("rounds", 1);
const pauseMs = numberArg("pause-ms", 1000);
// Raw test sizes, set for USDC (6 decimals) -> SPYx (8 decimals); adjust for another pair.
const INPUT_SIZES = [25_000_000n, 1_000_000_000n, 10_000_000_000n, 50_000_000_000n];
const OUTPUT_SIZES = [1_000_000n, 10_000_000n, 100_000_000n, 1_000_000_000n];
const { connection } = instrumentedConnection(rpcUrl);

type Funder = { owner: PublicKey; tokenAccount: PublicKey; balance: bigint };

const isPayingWallet = async (owner: PublicKey): Promise<boolean> => {
  const account = await connection.getAccountInfo(owner);
  return Boolean(account?.owner.equals(SystemProgram.programId) && account.lamports > 50_000_000);
};

/** The owner's biggest token account for `mint`, if the owner can pay fees and rent. */
async function funderFromOwner(ownerAddress: string, mint: string): Promise<Funder | undefined> {
  const owner = new PublicKey(ownerAddress);
  if (!(await isPayingWallet(owner))) return undefined;
  const { value } = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) });
  // A frozen account would make the simulation fail for reasons unrelated to the quote.
  const usable = value.filter((item) => item.account.data.parsed.info.state === "initialized");
  const accounts = usable.map((item) => ({
    owner,
    tokenAccount: item.pubkey,
    balance: BigInt(item.account.data.parsed.info.tokenAmount.amount as string)
  }));
  return accounts.sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1))[0];
}

/**
 * Who to simulate as, cheapest source first: an owner from the environment, then the mint's largest
 * holders, then recent traders of the pools. Public RPCs often throttle getTokenLargestAccounts.
 */
async function findFunder(mint: string, envOwner: string | undefined): Promise<Funder | undefined> {
  if (envOwner) return funderFromOwner(envOwner, mint);

  const owners = new Set<string>();
  try {
    const largest = await connection.getTokenLargestAccounts(new PublicKey(mint));
    const accounts = await connection.getMultipleParsedAccounts(largest.value.map((item) => item.address));
    for (const account of accounts.value) {
      const owner = (account?.data as { parsed?: { info?: { owner: string } } })?.parsed?.info?.owner;
      if (owner) owners.add(owner);
    }
  } catch (error) {
    console.log(`largest holders unavailable for ${mint.slice(0, 6)}, using recent traders`);
    for (const poolId of poolIds) {
      const signatures = await connection.getSignaturesForAddress(new PublicKey(poolId), { limit: 15 });
      for (const { signature } of signatures) {
        await sleep(pauseMs / 2);
        const tx = await connection.getTransaction(signature, { maxSupportedTransactionVersion: 0 }).catch(() => null);
        for (const balance of tx?.meta?.postTokenBalances ?? []) {
          if (balance.mint === mint && balance.owner) owners.add(balance.owner);
        }
      }
    }
  }

  let best: Funder | undefined;
  for (const owner of owners) {
    await sleep(pauseMs / 2);
    const candidate = await funderFromOwner(owner, mint).catch(() => undefined);
    if (candidate && (!best || candidate.balance > best.balance)) best = candidate;
  }
  return best;
}

const tokenAmountOf = (data: Buffer | null | undefined): bigint => (data ? data.readBigUInt64LE(64) : 0n);

async function simulate(conn: Connection, provider: RaydiumClmmQuoteProvider, input: string, amount: bigint, funder: Funder) {
  const quote = await provider.fetchBaseInQuote({ inputMint: input, outputMint: input === inputMint ? outputMint : inputMint, amount });
  const snapshot = provider.poolSnapshots[0]!;
  const { poolInfo, poolKeys, computePoolInfo } = snapshot;
  const inputIsA = poolInfo.mintA.address === input;
  const outMint = inputIsA ? poolInfo.mintB : poolInfo.mintA;
  const outMintKey = new PublicKey(outMint.address);
  const outProgram = new PublicKey(outMint.programId);
  const outAta = getAssociatedTokenAddressSync(outMintKey, funder.owner, true, outProgram);

  const before = await conn.getAccountInfo(outAta);
  const swap = ClmmInstrument.makeSwapBaseInInstructions({
    poolInfo,
    poolKeys,
    observationId: computePoolInfo.observationId,
    ownerInfo: {
      wallet: funder.owner,
      tokenAccountA: inputIsA ? funder.tokenAccount : outAta,
      tokenAccountB: inputIsA ? outAta : funder.tokenAccount
    },
    inputMint: new PublicKey(input),
    amountIn: new BN(amount.toString()),
    amountOutMin: new BN(0), // Measure the real output rather than reverting on a threshold.
    sqrtPriceLimitX64: new BN(0),
    remainingAccounts: quote.remainingAccounts.map((account) => new PublicKey(account))
  });
  const message = new TransactionMessage({
    payerKey: funder.owner,
    recentBlockhash: PublicKey.default.toBase58(), // Replaced by the RPC below.
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }),
      createAssociatedTokenAccountIdempotentInstruction(funder.owner, outAta, funder.owner, outMintKey, outProgram),
      ...swap.instructions
    ]
  }).compileToV0Message();
  const simulated = await conn.simulateTransaction(new VersionedTransaction(message), {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [outAta.toBase58()] }
  });
  if (simulated.value.err) {
    return { quote, error: JSON.stringify(simulated.value.err), logs: simulated.value.logs?.slice(-4) };
  }
  const post = simulated.value.accounts?.[0];
  const actual = tokenAmountOf(post ? Buffer.from(post.data[0]!, "base64") : null) - tokenAmountOf(before?.data);
  return { quote, actual, slot: simulated.context.slot, unitsConsumed: simulated.value.unitsConsumed };
}

const funders = new Map<string, Funder | undefined>([
  [inputMint, await findFunder(inputMint, process.env.SIM_FUNDER_INPUT)],
  [outputMint, await findFunder(outputMint, process.env.SIM_FUNDER_OUTPUT)]
]);
for (const [mint, funder] of funders) {
  console.log(`${mint.slice(0, 6)} funder: ${funder ? `${funder.owner.toBase58()} balance ${funder.balance}` : "none found"}`);
}

const rows: Record<string, unknown>[] = [];

for (let r = 0; r < rounds; r++) {
  for (const poolId of poolIds) {
    for (const [input, sizes] of [[inputMint, INPUT_SIZES], [outputMint, OUTPUT_SIZES]] as const) {
      const funder = funders.get(input);
      if (!funder) continue;
      for (const amount of sizes) {
        if (amount > funder.balance) continue;
        const base = { round: r, pool: poolId.slice(0, 6), input: input.slice(0, 6), amount };
        try {
          // A fresh provider per case keeps the gap between snapshot and simulation as short as possible.
          const provider = await createRaydiumClmmQuoteProvider({ connection, poolIds: [poolId] });
          const poolKey = new PublicKey(poolId);
          const poolBefore = await connection.getAccountInfo(poolKey);
          const outcome = await simulate(connection, provider, input, amount, funder);
          const poolAfter = await connection.getAccountInfo(poolKey);
          const stateMatched = Boolean(poolBefore && poolAfter && poolBefore.data.equals(poolAfter.data));
          if ("error" in outcome) {
            rows.push({ ...base, status: "sim-error", error: outcome.error, logs: outcome.logs });
          } else {
            const diff = outcome.actual - outcome.quote.outAmount;
            const diffBps = (Number(diff) / Number(outcome.actual)) * 10_000;
            rows.push({
              ...base,
              status: "ok",
              quoted: outcome.quote.outAmount,
              simulated: outcome.actual,
              diffRaw: diff,
              diffBps: round(diffBps, 4),
              stateMatched,
              unitsConsumed: outcome.unitsConsumed
            });
          }
        } catch (error) {
          rows.push({ ...base, status: "quote-error", error: error instanceof Error ? error.message.slice(-90) : String(error) });
        }
        console.log(rows[rows.length - 1]);
        await sleep(pauseMs);
      }
    }
  }
}

const ok = rows.filter((row) => row.status === "ok");
const matched = ok.filter((row) => row.stateMatched);
const result = {
  rpcHost: rpcHost(rpcUrl),
  total: rows.length,
  byStatus: Object.fromEntries(["ok", "sim-error", "quote-error"].map((status) => [status, rows.filter((row) => row.status === status).length])),
  stateMatched: {
    n: matched.length,
    exact: matched.filter((row) => row.diffRaw === 0n).length,
    absDiffBps: percentiles(matched.map((row) => Math.abs(row.diffBps as number)))
  },
  stateMoved: {
    n: ok.length - matched.length,
    absDiffBps: percentiles(ok.filter((row) => !row.stateMatched).map((row) => Math.abs(row.diffBps as number)))
  },
  computeUnits: percentiles(ok.map((row) => row.unitsConsumed as number)),
  rows
};
console.dir({ ...result, rows: undefined }, { depth: null });
console.log(`saved ${writeResult("accuracy", result)}`);
