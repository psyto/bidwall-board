// Morpho read on chain: logs into an index, positions into loans, with a fake HyperEVM RPC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { morphoIndex, loans, MORPHO } from "../pkg/src/core.js";

const W = (n: bigint | number) => BigInt(n).toString(16).padStart(64, "0");
const A = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
const WHYPE = "0x5555555555555555555555555555555555555555", USDC = "0xb88339cb7199b77e23db6e890353e22632ba630f";
const ID = "0x" + "ab".repeat(32), ME = "0x" + "11".repeat(20);
const T_CREATE = "0xac4b2400f169220b0c0afdde7a0b32e775ba727ea1cb30b35f935cdaab8683ac";
const T_BORROW = "0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43";
const str = (s: string) => "0x" + W(32) + W(s.length) + Buffer.from(s).toString("hex").padEnd(64, "0");

function fakeRpc(head: number) {
  const answer = (q: any) => {
    if (q.method === "eth_blockNumber") return "0x" + head.toString(16);
    if (q.method === "eth_getLogs") return [
      { topics: [T_CREATE, ID], data: "0x" + A(USDC) + A(WHYPE) + W(0) + W(0) + W(770000000000000000n) },
      { topics: [T_BORROW, ID, "0x" + A(ME), "0x" + A(ME)], data: "0x" + W(0) + W(0) + W(0) },
    ];
    const { to, data } = q.params[0];
    if (data === "0x95d89b41") return str(to.toLowerCase() === USDC ? "USDC" : "WHYPE");
    if (data === "0x313ce567") return "0x" + W(to.toLowerCase() === USDC ? 6 : 18);
    if (data.startsWith("0x5c60e39a")) return "0x" + W(0) + W(0) + W(1000_000000n) + W(1000_000000n * 1_000_000n) + W(0) + W(0); // 1,000 USDC lent
    if (data.startsWith("0x93c52062")) return "0x" + W(0) + W(500_000000n * 1_000_000n) + W(20n * 10n ** 18n); // half the shares, 20 WHYPE
    throw new Error("unexpected " + data);
  };
  return async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    const r = Array.isArray(body) ? body.map((q: any) => ({ id: q.id, result: answer(q) })) : { id: 1, result: answer(body) };
    return { ok: true, status: 200, json: async () => r } as any;
  };
}

test("logs give the market and its borrower; positions give debt, collateral and the liquidation price", async () => {
  const f = fakeRpc(10);
  const ix = await morphoIndex({ from: 1, to: 0, markets: {}, accounts: {} }, 10, f);
  assert.deepEqual(Object.keys(ix.markets), [ID]);
  assert.equal(ix.markets[ID].loanSymbol, "USDC");
  assert.deepEqual(ix.accounts[ID], [ME]);
  const ls = await loans(WHYPE, f, ix);
  assert.equal(ls.length, 1);
  assert.equal(ls[0].tokens, 20);
  assert.ok(Math.abs(ls[0].debt - 500) < 0.001, `debt ${ls[0].debt}`);
  assert.ok(Math.abs(ls[0].liqPx - 500 / (20 * 0.77)) < 1e-6);
  assert.equal(MORPHO, "0x68e37dE8d93d3496ae143F2E900490f6280C57cD");
});
