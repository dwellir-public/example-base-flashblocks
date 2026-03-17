# Base Flashblocks Visualizer

See the difference between 200ms pre-confirmations and 2-second block finality -- live in your browser. Powered by [Dwellir](https://www.dwellir.com) RPC infrastructure.

## What Are Flashblocks?

Base processes blocks every 2 seconds. That's the clock your dApp sees when it calls `eth_getBlockByNumber("latest")`. Two seconds between state updates might sound fast, but for trading, gaming, or any UX where responsiveness matters, it's a noticeable lag.

Flashblocks change this by splitting each 2-second block into 10 sub-blocks (flashblocks), each produced roughly every 200 milliseconds. The sequencer streams these sub-blocks to flashblock-aware RPC nodes, which expose the pre-confirmed state through the `pending` block tag.

The result: your app can read state that's 10x more current, with no changes to your smart contracts and a single-word change in your RPC calls.

### Architecture at a Glance

```
Sequencer (op-rbuilder)
    │
    ├── Flashblock 1 (0-200ms)     ── streamed to nodes
    ├── Flashblock 2 (200-400ms)
    ├── ...
    └── Flashblock 10 (1800-2000ms) ── sealed as full block
                                          │
                                     "latest" tag
```

Each flashblock contains executed transactions with receipts. Nodes that receive these flashblocks expose their cumulative state through the `pending` tag.

### Supported RPC Methods

The following methods accept `"pending"` as the block tag on flashblock-aware endpoints:

| Method | What you get |
| --- | --- |
| `eth_getBlockByNumber` | The in-progress block with all pre-confirmed transactions |
| `eth_getBalance` | Account balance including pending flashblock effects |
| `eth_getTransactionCount` | Nonce reflecting pending transactions |
| `eth_call` | Contract reads against pre-confirmed state |
| `eth_getTransactionReceipt` | Receipt before full block confirmation |
| `eth_estimateGas` | Gas estimation against the latest flashblock |
| `eth_getLogs` | Logs from pending flashblocks |

## What We're Building

A side-by-side visualization that polls the same Dwellir endpoint using two different block tags:

- **Left panel (Flashblocks)**: Polls with `"pending"` every 250ms. Shows the block as it's being constructed -- transaction count growing, gas filling up.
- **Right panel (Standard)**: Polls with `"latest"` every 2 seconds. Shows only fully confirmed blocks.

After running for a few seconds, the difference is obvious: the flashblocks side accumulates roughly 10x more updates, and you can see transactions appear seconds before they're finalized.

No wallet connection required. No test ETH needed. It's a read-only demo that works against Base mainnet with real traffic.

## Prerequisites

- **Node.js 18+**
- **A Dwellir account** -- sign up free at [dashboard.dwellir.com](https://dashboard.dwellir.com)

## Quick Start

```bash
git clone https://github.com/dwellir-public/example-base-flashblocks.git
cd example-base-flashblocks
npm install
cp .env.example .env.local
```

Edit `.env.local` and add your Dwellir API key:

```
NEXT_PUBLIC_DWELLIR_API_KEY=your-api-key-here
NEXT_PUBLIC_NETWORK=mainnet
```

Your Dwellir API key is a UUID you'll find in the [Dwellir dashboard](https://dashboard.dwellir.com) under "API Keys". A free account works for this demo.

Then run:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). If you set the API key in `.env.local`, the demo starts automatically. Otherwise, paste your key in the input field and click **Start**.

### Endpoints

| Network | Endpoint |
| --- | --- |
| Mainnet | `https://api-base-mainnet-archive.n.dwellir.com/{key}` |
| Sepolia | `https://api-base-sepolia-archive.n.dwellir.com/{key}` |

## Code Walkthrough

The entire demo lives in one component: `src/components/FlashblocksDemo.tsx`.

### The RPC Call

Both panels use the same function to talk to Dwellir:

```typescript
async function callRpc(method: string, params: unknown[]) {
  const start = performance.now();
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method,
      params,
    }),
  });
  const data = await res.json();
  return {
    result: data.result,
    latency: Math.round(performance.now() - start),
  };
}
```

This is raw JSON-RPC -- no library abstraction. You can see exactly what goes over the wire.

### The Only Difference: Block Tag

Flashblocks panel:

```typescript
const { result, latency } = await callRpc("eth_getBlockByNumber", [
  "pending",  // <-- this is the only difference
  false,
]);
```

Standard panel:

```typescript
const { result, latency } = await callRpc("eth_getBlockByNumber", [
  "latest",   // <-- standard finalized blocks
  false,
]);
```

Same endpoint. Same method. One word changes everything.

### Polling Cadence

```typescript
const FLASH_INTERVAL = 250;    // Poll pending every 250ms
const STANDARD_INTERVAL = 2000; // Poll latest every 2s

flashTimer.current = setInterval(pollFlash, FLASH_INTERVAL);
standardTimer.current = setInterval(pollStandard, STANDARD_INTERVAL);
```

The flashblocks panel polls faster because there's new data to read every ~200ms. Polling `latest` more frequently would just return the same block.

### Change Detection

The flashblocks panel only records an update when data actually changes:

```typescript
// Skip if nothing changed
if (prev && prev.txCount === block.txCount && prev.number === block.number)
  return;
```

This means the update counter reflects real flashblock progression, not redundant polls.

### What You See

As the demo runs, notice:

1. **The flashblocks panel updates constantly.** Transaction counts tick up, gas bars fill progressively. You're watching the block being built in real time.

2. **The standard panel jumps every ~2 seconds.** It shows a complete block with final transaction counts -- but you had to wait 2 seconds for it.

3. **The speed multiple in the stats bar** settles around 8-10x. This is the flashblocks advantage: 10 sub-block updates per full block cycle.

4. **"New block" events** appear in the flashblocks feed when a 2-second cycle completes and a new block starts building. You'll see the transaction count reset to a small number and start growing again.

## Going Further

### Use viem's Built-in Preconf Chain

For production apps, use viem's `baseSepoliaPreconf` or define a custom preconf chain:

```typescript
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";

// Custom preconf chain -- sets pending as the default block tag
const basePreconf = {
  ...base,
  name: "Base (Flashblocks)",
  rpcUrls: {
    default: {
      http: [`https://api-base-mainnet-archive.n.dwellir.com/${API_KEY}`],
    },
  },
  experimental_preconfirmationTime: 200,
};

const client = createPublicClient({
  chain: basePreconf,
  transport: http(),
});

// getBlock() now defaults to "pending" automatically
const block = await client.getBlock();
```

### WebSocket Subscriptions

Dwellir supports flashblock-specific WebSocket subscriptions for even lower latency:

```typescript
const ws = new WebSocket(
  `wss://api-base-mainnet-archive.n.dwellir.com/${API_KEY}`
);

ws.onopen = () => {
  // Subscribe to new flashblock events
  ws.send(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_subscribe",
    params: ["newFlashblocks"],
  }));
};

ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  console.log("Flashblock update:", data);
};
```

Available subscriptions:

- `newFlashblocks` -- new flashblock headers
- `newFlashblockTransactions` -- individual transactions as they're pre-confirmed
- `pendingLogs` -- log events from pending flashblocks

### Synchronous Transaction Submission

Dwellir also supports `eth_sendRawTransactionSync`, which returns a receipt in ~200ms instead of requiring you to poll for confirmation:

```typescript
const receipt = await callRpc("eth_sendRawTransactionSync", [signedTx]);
// receipt is available immediately -- no polling needed
```

## Project Structure

```
example-base-flashblocks/
├── src/
│   ├── app/
│   │   ├── layout.tsx          # Root layout, fonts, metadata
│   │   ├── page.tsx            # Renders the demo component
│   │   └── globals.css         # Dwellir tokens + all styles
│   └── components/
│       └── FlashblocksDemo.tsx  # All demo logic in one file
├── .env.example                # API key template
├── package.json
├── next.config.ts
└── tsconfig.json
```

The entire visualization is one React component (~350 lines). No external UI libraries, no state management frameworks. Raw `fetch` calls to JSON-RPC. Easy to read, easy to fork.

## Resources

- [Dwellir Dashboard](https://dashboard.dwellir.com) -- get your API key
- [Dwellir Base Docs](https://www.dwellir.com/docs/base) -- endpoint reference
- [Base Flashblocks Docs](https://docs.base.org/chain/flashblocks) -- official specification
- [viem Documentation](https://viem.sh) -- TypeScript Ethereum library with preconf support

---

Built by [Dwellir](https://www.dwellir.com) -- blockchain infrastructure for developers and AI agents.
