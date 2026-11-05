import { readFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";

export type RpcFixture = {
  recordedAt: string;
  poolIds: string[];
  responses: Record<string, unknown>;
};

type RecordedAccount = { data: [string, string] } & Record<string, unknown>;
type RecordedAccounts = { context: { slot: number }; value: (RecordedAccount | null)[] };

/** The identity of an RPC call: everything in the request except its random id. */
export function rpcKey(body: string): string {
  const { method, params } = JSON.parse(body) as { method: string; params?: unknown };
  return JSON.stringify({ method, params: params ?? [] });
}

export function loadFixture(path: URL | string): RpcFixture {
  return JSON.parse(readFileSync(path, "utf8")) as RpcFixture;
}

function indexAccounts(fixture: RpcFixture): Map<string, RecordedAccount> {
  const accounts = new Map<string, RecordedAccount>();
  for (const [key, result] of Object.entries(fixture.responses)) {
    const { method, params } = JSON.parse(key) as { method: string; params: [string[], { encoding?: string }?] };
    if (method !== "getMultipleAccounts" || params[1]?.encoding === "jsonParsed") continue;
    params[0].forEach((address, index) => {
      const account = (result as RecordedAccounts).value[index];
      if (account) accounts.set(address, account);
    });
  }
  return accounts;
}

/** Every account's raw bytes in a recording, by address. */
export function fixtureAccountData(fixture: RpcFixture): Map<string, Buffer> {
  return new Map([...indexAccounts(fixture)].map(([address, account]) => [address, Buffer.from(account.data[0], "base64")]));
}

export type ReplayOptions = {
  onCall?: (method: string) => void;
  /** Delay every answer, to open a window for races. */
  delayMs?: number;
  /** A second recording to serve accounts the first one does not have. */
  fallback?: RpcFixture;
};

/** A Connection answered entirely from a recording. An unrecorded call fails instead of reaching the network. */
export function replayConnection(fixture: RpcFixture, options: ReplayOptions | ((method: string) => void) = {}): Connection {
  const { onCall, delayMs, fallback } = typeof options === "function" ? ({ onCall: options } as ReplayOptions) : options;
  const accounts = new Map([...(fallback ? indexAccounts(fallback) : []), ...indexAccounts(fixture)]);

  const answer = (body: string, method: string, params: unknown): unknown => {
    const key = rpcKey(body);
    if (key in fixture.responses) return fixture.responses[key];
    if (method === "getSlot") return 1;
    if (method === "getMultipleAccounts") {
      const [addresses] = params as [string[]];
      return { context: { slot: 1 }, value: addresses.map((address) => accounts.get(address) ?? null) };
    }
    throw new Error(`Call not in fixture: ${key.slice(0, 200)}`);
  };

  const replayFetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = String(init?.body);
    const request = JSON.parse(body) as { id: unknown; method: string; params?: unknown };
    onCall?.(request.method);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: answer(body, request.method, request.params) }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  return new Connection("http://replay.invalid", {
    commitment: "confirmed",
    fetch: replayFetch as never,
    disableRetryOnRateLimit: true
  });
}
