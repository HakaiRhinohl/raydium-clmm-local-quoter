import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createLiveRaydiumClmmQuoteProvider, createRaydiumClmmQuoteProvider } from "../src/index.js";
import { FakeRpcWs } from "./helpers/fake-rpc-ws.js";
import { loadFixture, replayConnection } from "./helpers/rpc-replay.js";

const fixture = loadFixture(new URL("./fixtures/spyx-usdc.json", import.meta.url));
const HEADERS = { "x-token": "test-token" };

test("the static provider sends rpcHeaders on HTTP requests", async () => {
  const seen: (string | string[] | undefined)[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers["x-token"]);
    response.writeHead(401).end("unauthorized");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  await assert.rejects(
    createRaydiumClmmQuoteProvider({
      solanaRpcUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      rpcHeaders: HEADERS,
      poolIds: fixture.poolIds
    })
  );
  server.close();
  assert.ok(seen.length > 0);
  assert.ok(seen.every((value) => value === "test-token"));
});

test("the live provider sends rpcHeaders on the WebSocket handshake", async () => {
  const ws = await FakeRpcWs.start();
  const provider = await createLiveRaydiumClmmQuoteProvider({
    connection: replayConnection(fixture),
    poolIds: fixture.poolIds,
    wsUrl: ws.url,
    rpcHeaders: HEADERS
  });
  provider.close();
  await ws.close();
  assert.equal(ws.lastHandshakeHeaders["x-token"], "test-token");
});
