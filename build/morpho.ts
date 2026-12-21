// site/morpho.json: Morpho markets on HyperEVM against the covered collateral with a dollar loan asset,
// and every account that has posted collateral or borrowed in them, from CreateMarket,
// SupplyCollateral and Borrow logs since Morpho's
// deployment. Extended from the previous file when there is one. Read by core.js's loans().
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { evm, morphoIndex } from "../pkg/src/core.js";

const FILE = new URL("../site/morpho.json", import.meta.url);
const DEPLOYED = 1_988_429; // first block with Morpho's code on HyperEVM (found by bisecting eth_getCode)
const head = Number(await evm({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }));
const ix = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { from: DEPLOYED, to: DEPLOYED - 1, markets: {}, accounts: {} };
const t0 = Date.now();
await morphoIndex(ix, head);
ix.builtAt = new Date().toISOString();
writeFileSync(FILE, JSON.stringify(ix));
const n = Object.values(ix.accounts).reduce((s: number, b: any) => s + b.length, 0);
console.log(`morpho.json: ${Object.keys(ix.markets).length} markets, ${n} accounts, to block ${ix.to} (${Math.round((Date.now() - t0) / 1000)} s)`);
