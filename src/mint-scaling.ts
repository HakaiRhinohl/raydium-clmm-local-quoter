import { PublicKey, type Connection } from "@solana/web3.js";

export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** Token-2022 ScaledUiAmount extension: UI amount = raw amount * multiplier / 10^decimals. */
export type ScaledUiConfig = {
  multiplier: string;
  newMultiplier: string;
  newMultiplierEffectiveTimestamp: number;
};

type ParsedExtension = { extension: string; state?: Record<string, unknown> };

/**
 * Reads the scaled-UI config out of a jsonParsed Token-2022 mint. Fails closed: a mint the RPC
 * could not fully parse may be hiding a multiplier, and a silently wrong UI amount is worse than
 * an error at startup.
 */
export function parseScaledUiConfig(mint: string, data: unknown): ScaledUiConfig | undefined {
  const parsed = (data as { parsed?: { info?: { extensions?: ParsedExtension[] } } } | null)?.parsed;
  if (!parsed?.info) {
    throw new Error(`RPC did not return parsed mint data for ${mint}; cannot determine its UI multiplier`);
  }

  const extensions = parsed.info.extensions ?? [];
  if (extensions.some((item) => item.extension === "unparseableExtension")) {
    throw new Error(`RPC could not parse every Token-2022 extension of ${mint}; cannot determine its UI multiplier`);
  }

  const state = extensions.find((item) => item.extension === "scaledUiAmountConfig")?.state;
  if (!state) return undefined;
  return {
    multiplier: String(state.multiplier),
    newMultiplier: String(state.newMultiplier),
    newMultiplierEffectiveTimestamp: Number(state.newMultiplierEffectiveTimestamp)
  };
}

/** The issuer can schedule a new multiplier, so the active one depends on the time of the quote. */
export function activeUiMultiplier(config: ScaledUiConfig | undefined, nowMs: number): string {
  if (!config) return "1";
  return nowMs / 1000 >= config.newMultiplierEffectiveTimestamp ? config.newMultiplier : config.multiplier;
}

export async function fetchScaledUiConfigs(
  connection: Connection,
  token2022Mints: readonly string[]
): Promise<Map<string, ScaledUiConfig>> {
  const configs = new Map<string, ScaledUiConfig>();
  if (token2022Mints.length === 0) return configs;

  const accounts = await connection.getMultipleParsedAccounts(token2022Mints.map((mint) => new PublicKey(mint)));
  token2022Mints.forEach((mint, index) => {
    const config = parseScaledUiConfig(mint, accounts.value[index]?.data ?? null);
    if (config) configs.set(mint, config);
  });
  return configs;
}
