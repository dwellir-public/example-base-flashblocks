"use client";

import { useState, useEffect, useRef, useCallback } from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface BlockData {
  number: number;
  hash: string;
  timestamp: number;
  gasUsed: number;
  gasLimit: number;
  txCount: number;
  baseFeePerGas: number;
  txHashes: string[];
}

interface FeedEvent {
  id: number;
  time: number;
  blockNumber: number;
  txCount: number;
  txDelta: number;
  latency: number;
  isNewBlock: boolean;
}

interface PanelState {
  current: BlockData | null;
  previous: BlockData | null;
  updateCount: number;
  totalLatency: number;
  events: FeedEvent[];
  lastUpdateTime: number;
}

interface TxTrace {
  hash: string;
  mode: "wallet" | "auto";
  sentAt: number | null;
  flashSeenAt: number | null;
  confirmedAt: number | null;
  blockNumber: number | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FLASH_INTERVAL = 200;
const STANDARD_INTERVAL = 2000;
const MAX_EVENTS = 30;
const ENDPOINTS: Record<string, string> = {
  mainnet: "https://api-base-mainnet-archive.n.dwellir.com",
  sepolia: "https://api-base-sepolia-archive.n.dwellir.com",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hex(val: string | null | undefined): number {
  if (!val) return 0;
  return parseInt(val, 16);
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function fmtGas(gas: number): string {
  if (gas >= 1_000_000) return (gas / 1_000_000).toFixed(1) + "M";
  if (gas >= 1_000) return (gas / 1_000).toFixed(0) + "K";
  return gas.toString();
}

function fmtMs(ms: number): string {
  if (ms >= 1000) return (ms / 1000).toFixed(2) + "s";
  return ms + "ms";
}

function parseBlock(raw: Record<string, unknown>): BlockData {
  const txs = Array.isArray(raw.transactions) ? raw.transactions : [];
  return {
    number: hex(raw.number as string),
    hash: (raw.hash as string) ?? "pending",
    timestamp: hex(raw.timestamp as string),
    gasUsed: hex(raw.gasUsed as string),
    gasLimit: hex(raw.gasLimit as string),
    txCount: txs.length,
    baseFeePerGas: hex(raw.baseFeePerGas as string),
    txHashes: txs.map((t: unknown) =>
      typeof t === "string" ? t : ((t as Record<string, string>)?.hash ?? "")
    ),
  };
}

function emptyPanel(): PanelState {
  return {
    current: null,
    previous: null,
    updateCount: 0,
    totalLatency: 0,
    events: [],
    lastUpdateTime: 0,
  };
}

let eventIdCounter = Math.floor(Math.random() * 1e9);

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export default function FlashblocksDemo() {
  const network = (process.env.NEXT_PUBLIC_NETWORK as string) || "mainnet";
  const envKey = process.env.NEXT_PUBLIC_DWELLIR_API_KEY ?? "";

  const [apiKey, setApiKey] = useState(envKey);
  const [keyInput, setKeyInput] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [flash, setFlash] = useState<PanelState>(emptyPanel);
  const [standard, setStandard] = useState<PanelState>(emptyPanel);
  const [flashPulse, setFlashPulse] = useState(false);

  const [txTrace, setTxTrace] = useState<TxTrace | null>(null);
  const [txStatus, setTxStatus] = useState("idle");
  const [autoTrackArmed, setAutoTrackArmed] = useState(false);

  const txTraceRef = useRef<TxTrace | null>(null);
  const autoTrackRef = useRef(false);
  const flashRef = useRef(flash);
  const standardRef = useRef(standard);
  const flashTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const standardTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const txPollTimer = useRef<ReturnType<typeof setInterval>>(undefined);

  flashRef.current = flash;
  standardRef.current = standard;
  txTraceRef.current = txTrace;
  autoTrackRef.current = autoTrackArmed;

  useEffect(() => {
    if (envKey) {
      setApiKey(envKey);
      setIsRunning(true);
    }
  }, [envKey]);

  // -----------------------------------------------------------------------
  // RPC
  // -----------------------------------------------------------------------

  const rpcUrl = `${ENDPOINTS[network] ?? ENDPOINTS.mainnet}/${apiKey}`;

  const callRpc = useCallback(
    async (method: string, params: unknown[]) => {
      const start = performance.now();
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.error) throw new Error(data.error.message);
      return { result: data.result, latency: Math.round(performance.now() - start) };
    },
    [rpcUrl],
  );

  // -----------------------------------------------------------------------
  // Flash poll
  // -----------------------------------------------------------------------

  const pollFlash = useCallback(async () => {
    try {
      const { result, latency } = await callRpc("eth_getBlockByNumber", ["pending", false]);
      if (!result) return;

      const block = parseBlock(result);
      const prev = flashRef.current.current;
      if (prev && prev.txCount === block.txCount && prev.number === block.number) return;

      const isNewBlock = prev !== null && block.number !== prev.number;
      const txDelta = prev && !isNewBlock ? block.txCount - prev.txCount : block.txCount;

      // Check if tracked tx appeared in this flashblock
      const trace = txTraceRef.current;
      if (trace && !trace.flashSeenAt && trace.hash) {
        const lower = trace.hash.toLowerCase();
        if (block.txHashes.some((h) => h.toLowerCase() === lower)) {
          setTxTrace((p) =>
            p ? { ...p, flashSeenAt: Date.now(), blockNumber: block.number } : p,
          );
        }
      }

      // Auto-track: pick a tx from new arrivals
      if (autoTrackRef.current && !txTraceRef.current && txDelta > 0 && block.txHashes.length > 0) {
        const hash = block.txHashes[block.txHashes.length - 1];
        if (hash) {
          setTxTrace({
            hash,
            mode: "auto",
            sentAt: null,
            flashSeenAt: Date.now(),
            confirmedAt: null,
            blockNumber: block.number,
          });
          setTxStatus("tracking");
          setAutoTrackArmed(false);
        }
      }

      const evt: FeedEvent = {
        id: ++eventIdCounter,
        time: Date.now(),
        blockNumber: block.number,
        txCount: block.txCount,
        txDelta,
        latency,
        isNewBlock,
      };

      setFlash((s) => ({
        current: block,
        previous: prev,
        updateCount: s.updateCount + 1,
        totalLatency: s.totalLatency + latency,
        events: [evt, ...s.events].slice(0, MAX_EVENTS),
        lastUpdateTime: Date.now(),
      }));

      setFlashPulse(true);
      setTimeout(() => setFlashPulse(false), 200);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [callRpc]);

  // -----------------------------------------------------------------------
  // Standard poll
  // -----------------------------------------------------------------------

  const pollStandard = useCallback(async () => {
    try {
      const { result, latency } = await callRpc("eth_getBlockByNumber", ["latest", false]);
      if (!result) return;

      const block = parseBlock(result);
      const prev = standardRef.current.current;
      const isNewBlock = prev !== null && block.number !== prev.number;

      const trace = txTraceRef.current;
      if (trace && trace.blockNumber === block.number && !trace.confirmedAt) {
        setTxTrace((p) => (p ? { ...p, confirmedAt: Date.now() } : p));
        setTxStatus("done");
      }

      const evt: FeedEvent = {
        id: ++eventIdCounter,
        time: Date.now(),
        blockNumber: block.number,
        txCount: block.txCount,
        txDelta: 0,
        latency,
        isNewBlock,
      };

      setStandard((s) => ({
        current: block,
        previous: prev,
        updateCount: s.updateCount + 1,
        totalLatency: s.totalLatency + latency,
        events: [evt, ...s.events].slice(0, MAX_EVENTS),
        lastUpdateTime: Date.now(),
      }));

      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [callRpc]);

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  useEffect(() => {
    if (!isRunning || !apiKey) return;
    pollFlash();
    pollStandard();
    flashTimer.current = setInterval(pollFlash, FLASH_INTERVAL);
    standardTimer.current = setInterval(pollStandard, STANDARD_INTERVAL);
    return () => {
      clearInterval(flashTimer.current);
      clearInterval(standardTimer.current);
    };
  }, [isRunning, apiKey, pollFlash, pollStandard]);

  // Receipt polling for wallet-sent txs
  useEffect(() => {
    if (!txTrace || !txTrace.hash || txTrace.flashSeenAt || txTrace.mode !== "wallet") {
      clearInterval(txPollTimer.current);
      return;
    }
    const poll = async () => {
      try {
        const { result } = await callRpc("eth_getTransactionReceipt", [txTrace.hash]);
        if (result) {
          const blockNum = hex(result.blockNumber as string);
          setTxTrace((p) =>
            p && !p.flashSeenAt ? { ...p, flashSeenAt: Date.now(), blockNumber: blockNum } : p,
          );
        }
      } catch {
        /* ignore */
      }
    };
    txPollTimer.current = setInterval(poll, 100);
    return () => clearInterval(txPollTimer.current);
  }, [txTrace?.hash, txTrace?.flashSeenAt, txTrace?.mode, callRpc]);

  // -----------------------------------------------------------------------
  // Handlers
  // -----------------------------------------------------------------------

  function handleStart() {
    if (!keyInput.trim()) return;
    setApiKey(keyInput.trim());
    setIsRunning(true);
    setFlash(emptyPanel());
    setStandard(emptyPanel());
    setTxTrace(null);
    setTxStatus("idle");
    setError(null);
  }

  function handleStop() {
    setIsRunning(false);
    clearInterval(flashTimer.current);
    clearInterval(standardTimer.current);
    clearInterval(txPollTimer.current);
  }

  function handleAutoTrack() {
    const current = flashRef.current.current;
    if (current && current.txHashes.length > 0) {
      const hash = current.txHashes[current.txHashes.length - 1];
      setTxTrace({
        hash,
        mode: "auto",
        sentAt: null,
        flashSeenAt: Date.now(),
        confirmedAt: null,
        blockNumber: current.number,
      });
      setTxStatus("tracking");
    } else {
      setAutoTrackArmed(true);
      setTxStatus("armed");
    }
  }

  async function handleWalletSend() {
    const ethereum = (window as unknown as Record<string, unknown>)?.ethereum as
      | { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }
      | undefined;
    if (!ethereum) {
      setError("No wallet detected. Install MetaMask to send test transactions.");
      return;
    }
    try {
      setTxStatus("connecting");
      const accounts = (await ethereum.request({ method: "eth_requestAccounts" })) as string[];
      if (!accounts?.length) {
        setTxStatus("idle");
        return;
      }
      const account = accounts[0];

      const chainId = (await ethereum.request({ method: "eth_chainId" })) as string;
      const expected = network === "sepolia" ? "0x14a34" : "0x2105";
      if (chainId !== expected) {
        try {
          await ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: expected }],
          });
        } catch {
          setError(`Switch your wallet to Base ${network}`);
          setTxStatus("idle");
          return;
        }
      }

      setTxStatus("sending");
      const txHash = (await ethereum.request({
        method: "eth_sendTransaction",
        params: [{ from: account, to: account, value: "0x0", data: "0x" }],
      })) as string;

      setTxTrace({
        hash: txHash,
        mode: "wallet",
        sentAt: Date.now(),
        flashSeenAt: null,
        confirmedAt: null,
        blockNumber: null,
      });
      setTxStatus("tracking");
    } catch (err: unknown) {
      const e = err as { code?: number; message?: string };
      if (e.code === 4001) {
        setTxStatus("idle");
        return;
      }
      setError(e.message || "Failed to send transaction");
      setTxStatus("idle");
    }
  }

  function handleTxReset() {
    setTxTrace(null);
    setTxStatus("idle");
    setAutoTrackArmed(false);
    clearInterval(txPollTimer.current);
  }

  // -----------------------------------------------------------------------
  // Derived
  // -----------------------------------------------------------------------

  const flashAvgLatency =
    flash.updateCount > 0 ? Math.round(flash.totalLatency / flash.updateCount) : 0;
  const standardAvgLatency =
    standard.updateCount > 0 ? Math.round(standard.totalLatency / standard.updateCount) : 0;
  const speedMultiple =
    standard.updateCount > 0 ? Math.round(flash.updateCount / standard.updateCount) : 0;

  // -----------------------------------------------------------------------
  // Render: Setup
  // -----------------------------------------------------------------------

  if (!isRunning) {
    return (
      <div className="app">
        <Header network={network} />
        <div className="setup">
          <div className="setup-card">
            <h2>Connect to Dwellir</h2>
            <p>
              Enter your Dwellir API key to start streaming Base flashblocks. Get a free key at{" "}
              <a href="https://dashboard.dwellir.com" target="_blank" rel="noopener noreferrer">
                dashboard.dwellir.com
              </a>
            </p>
            {error && <div className="error-msg">{error}</div>}
            <div className="input-group">
              <input
                className="input"
                type="text"
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleStart()}
              />
              <button className="btn-primary" onClick={handleStart} disabled={!keyInput.trim()}>
                Start
              </button>
            </div>
            <ul className="setup-steps">
              <li data-step="1">Sign up at dashboard.dwellir.com</li>
              <li data-step="2">Copy your API key from the dashboard</li>
              <li data-step="3">Paste it above and hit Start</li>
            </ul>
          </div>
        </div>
      </div>
    );
  }

  // -----------------------------------------------------------------------
  // Render: Dashboard
  // -----------------------------------------------------------------------

  return (
    <div className="app">
      <Header network={network}>
        <div className="controls">
          <button className="btn-stop" onClick={handleStop}>
            Stop
          </button>
        </div>
      </Header>

      {error && <div className="error-msg">{error}</div>}

      <div className="stats-bar">
        <div className="stat-card">
          <div className="stat-label">Flash Updates</div>
          <div className="stat-value primary">{fmtNum(flash.updateCount)}</div>
          <div className="stat-sub">{flashAvgLatency}ms avg</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Standard Updates</div>
          <div className="stat-value">{fmtNum(standard.updateCount)}</div>
          <div className="stat-sub">{standardAvgLatency}ms avg</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Speed Multiple</div>
          <div className="stat-value primary">
            {speedMultiple > 0 ? `${speedMultiple}x` : "--"}
          </div>
          <div className="stat-sub">faster updates</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Latest Block</div>
          <div className="stat-value">
            {standard.current ? fmtNum(standard.current.number) : "--"}
          </div>
          <div className="stat-sub">
            {flash.current && flash.current.number > 0
              ? `pending: #${fmtNum(flash.current.number)}`
              : ""}
          </div>
        </div>
      </div>

      <TxRaceSection
        trace={txTrace}
        status={txStatus}
        network={network}
        onWalletSend={handleWalletSend}
        onAutoTrack={handleAutoTrack}
        onReset={handleTxReset}
      />

      <div className="panel-grid">
        <Panel
          title="Flashblocks"
          interval="~200ms"
          type="flash"
          state={flash}
          pulse={flashPulse}
        />
        <Panel
          title="Standard"
          interval="~2s"
          type="standard"
          state={standard}
          pulse={false}
        />
      </div>

      <div className="info-box">
        <h3>How it works</h3>
        <p>
          Both panels query the same Dwellir Base {network} endpoint. The left panel uses{" "}
          <code>eth_getBlockByNumber(&quot;pending&quot;)</code> to read pre-confirmed flashblock
          state that updates every ~200ms. The right panel uses{" "}
          <code>eth_getBlockByNumber(&quot;latest&quot;)</code> and only sees confirmed blocks every
          ~2 seconds. Flashblocks give your app up to{" "}
          {speedMultiple > 0 ? `${speedMultiple}x` : "10x"} faster state visibility with no code
          changes beyond swapping the block tag.
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

function Header({ network, children }: { network: string; children?: React.ReactNode }) {
  return (
    <header className="header">
      <div className="header-left">
        <span className="logo">dwellir</span>
        <div className="header-divider" />
        <span className="header-title">Base Flashblocks</span>
        <span className="network-badge">{network}</span>
      </div>
      {children}
    </header>
  );
}

// ---------------------------------------------------------------------------
// Transaction Race Section
// ---------------------------------------------------------------------------

function TxRaceSection({
  trace,
  status,
  network,
  onWalletSend,
  onAutoTrack,
  onReset,
}: {
  trace: TxTrace | null;
  status: string;
  network: string;
  onWalletSend: () => void;
  onAutoTrack: () => void;
  onReset: () => void;
}) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!trace || trace.confirmedAt) return;
    const t = setInterval(() => setNow(Date.now()), 50);
    return () => clearInterval(t);
  }, [trace?.hash, trace?.confirmedAt]);

  const isWallet = trace?.mode === "wallet";
  const startTime = isWallet ? trace?.sentAt ?? 0 : trace?.flashSeenAt ?? 0;

  const basescanUrl =
    network === "sepolia" ? "https://sepolia.basescan.org" : "https://basescan.org";
  const txUrl = trace?.hash ? `${basescanUrl}/tx/${trace.hash}` : null;
  const blockUrl =
    trace?.blockNumber ? `${basescanUrl}/block/${trace.blockNumber}` : null;

  return (
    <div className="tx-race">
      <div className="tx-race-header">
        <h3>Transaction Race</h3>
        <div className="tx-race-actions">
          {!trace && status !== "armed" && (
            <>
              <button
                className="btn-primary btn-sm"
                onClick={onWalletSend}
                disabled={status === "connecting" || status === "sending"}
              >
                {status === "connecting"
                  ? "Connecting..."
                  : status === "sending"
                    ? "Confirm in wallet..."
                    : "Send Test Tx"}
              </button>
              <button className="btn-auto btn-sm" onClick={onAutoTrack}>
                Track Live Tx
              </button>
            </>
          )}
          {status === "armed" && (
            <span className="tx-armed">Waiting for next transaction...</span>
          )}
          {(trace?.confirmedAt || status === "done") && (
            <button className="btn-primary btn-sm" onClick={onReset}>
              Try Again
            </button>
          )}
        </div>
      </div>

      {/* Idle: explain what this does */}
      {!trace && status !== "armed" && (
        <div className="tx-race-intro">
          <p className="tx-race-hint">
            See the speed difference for yourself. Pick a transaction from the live Base
            network and watch it race through two detection methods:
          </p>
          <div className="tx-race-explainer">
            <div className="tx-race-method">
              <span className="tx-race-tag flash">Flashblock</span>
              <span>
                Calls <code>eth_getBlockByNumber(&quot;pending&quot;)</code> &mdash; sees
                pre-confirmed state updated every ~200ms by the sequencer
              </span>
            </div>
            <div className="tx-race-method">
              <span className="tx-race-tag standard">Standard</span>
              <span>
                Calls <code>eth_getBlockByNumber(&quot;latest&quot;)</code> &mdash; only sees
                the transaction once the full 2-second block is sealed
              </span>
            </div>
          </div>
        </div>
      )}

      {trace && (
        <div className="tx-timeline-wrap">
          {/* Step-by-step status descriptions */}
          <div className="tx-steps">
            {/* Step 1: Sent / Picked */}
            <div className={`tx-step ${trace ? "done" : ""}`}>
              <span className="tx-step-num">1</span>
              <div className="tx-step-body">
                <div className="tx-step-title">
                  {isWallet ? "Transaction submitted" : "Transaction spotted in flashblock"}
                </div>
                <div className="tx-step-desc">
                  {isWallet
                    ? "Your zero-value self-transfer was broadcast to the Base network via your wallet."
                    : "We picked a live transaction from the flashblock feed to track its journey."}
                </div>
                {txUrl && (
                  <a
                    className="tx-step-link"
                    href={txUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View on Basescan &rarr;
                  </a>
                )}
              </div>
            </div>

            {/* Step 2: Flashblock detected */}
            <div
              className={`tx-step ${trace.flashSeenAt ? "done" : trace ? "active" : ""}`}
            >
              <span className="tx-step-num">2</span>
              <div className="tx-step-body">
                <div className="tx-step-title">
                  {trace.flashSeenAt
                    ? <>Visible via flashblock
                        {isWallet && trace.sentAt
                          ? <span className="tx-step-time"> in {fmtMs(trace.flashSeenAt - trace.sentAt)}</span>
                          : null}
                      </>
                    : "Waiting for flashblock detection..."}
                </div>
                <div className="tx-step-desc">
                  {trace.flashSeenAt
                    ? <>The sequencer included this transaction in a flashblock.
                        Your app sees it immediately via <code>eth_getBlockByNumber(&quot;pending&quot;)</code>.
                        {blockUrl && (
                          <>{" "}Block{" "}
                            <a
                              className="tx-step-link-inline"
                              href={blockUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              #{fmtNum(trace.blockNumber!)}
                            </a>
                          </>
                        )}
                      </>
                    : "The Base sequencer builds blocks incrementally. Every ~200ms it publishes a flashblock containing newly executed transactions..."}
                </div>
              </div>
            </div>

            {/* Step 3: Block confirmed */}
            <div
              className={`tx-step ${trace.confirmedAt ? "done" : trace.flashSeenAt ? "active" : ""}`}
            >
              <span className="tx-step-num">3</span>
              <div className="tx-step-body">
                <div className="tx-step-title">
                  {trace.confirmedAt
                    ? <>Block confirmed
                        {startTime
                          ? <span className="tx-step-time"> at {fmtMs(trace.confirmedAt - startTime)}</span>
                          : null}
                      </>
                    : "Waiting for block confirmation..."}
                </div>
                <div className="tx-step-desc">
                  {trace.confirmedAt
                    ? <>After the full 2-second block is sealed, <code>eth_getBlockByNumber(&quot;latest&quot;)</code> returns
                        the finalized block. Without flashblocks, your app would only see this
                        transaction now.
                      </>
                    : "The standard block takes ~2 seconds to finalize. Apps polling \"latest\" won't see this transaction until then."}
                </div>
              </div>
            </div>
          </div>

          {/* Visual timeline */}
          <div className="tx-timeline">
            {isWallet && (
              <>
                <div className="tx-node completed">
                  <div className="tx-dot" />
                  <div className="tx-label">Sent</div>
                  <div className="tx-time">0ms</div>
                </div>
                <div className={`tx-conn ${trace.flashSeenAt ? "done" : "active"}`}>
                  <div
                    className="tx-conn-fill"
                    style={{
                      width: trace.flashSeenAt
                        ? "100%"
                        : `${Math.min(100, ((now - startTime) / 500) * 100)}%`,
                    }}
                  />
                </div>
              </>
            )}

            <div
              className={`tx-node ${trace.flashSeenAt ? "completed" : startTime ? "active" : ""}`}
            >
              <div className="tx-dot" />
              <div className="tx-label">Flashblock</div>
              <div className="tx-time">
                {trace.flashSeenAt && startTime
                  ? isWallet
                    ? `+${fmtMs(trace.flashSeenAt - startTime)}`
                    : "0ms"
                  : isWallet
                    ? `+${fmtMs(now - startTime)}`
                    : "0ms"}
              </div>
            </div>

            <div
              className={`tx-conn ${trace.confirmedAt ? "done" : trace.flashSeenAt ? "active" : ""}`}
            >
              <div
                className="tx-conn-fill"
                style={{
                  width: trace.confirmedAt
                    ? "100%"
                    : trace.flashSeenAt
                      ? `${Math.min(100, ((now - trace.flashSeenAt) / 2500) * 100)}%`
                      : "0%",
                }}
              />
            </div>

            <div
              className={`tx-node ${trace.confirmedAt ? "completed" : trace.flashSeenAt ? "active" : ""}`}
            >
              <div className="tx-dot" />
              <div className="tx-label">Confirmed</div>
              <div className="tx-time">
                {trace.confirmedAt && startTime
                  ? `+${fmtMs(trace.confirmedAt - startTime)}`
                  : trace.flashSeenAt
                    ? `+${fmtMs(now - (isWallet ? startTime : trace.flashSeenAt))}...`
                    : "--"}
              </div>
            </div>
          </div>

          {/* Final verdict */}
          {trace.confirmedAt && trace.flashSeenAt && (
            <div className="tx-verdict">
              <div className="tx-verdict-headline">
                Flashblocks gave{" "}
                <strong>{fmtMs(trace.confirmedAt - trace.flashSeenAt)}</strong> of
                advance visibility
              </div>
              <div className="tx-verdict-detail">
                Your app could have reacted to this transaction{" "}
                {fmtMs(trace.confirmedAt - trace.flashSeenAt)} sooner &mdash; just by
                reading <code>&quot;pending&quot;</code> instead of{" "}
                <code>&quot;latest&quot;</code>. No new APIs, no WebSockets, one
                parameter change.
              </div>
              {txUrl && (
                <a
                  className="tx-verdict-link"
                  href={txUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Verify on Basescan &rarr;
                </a>
              )}
            </div>
          )}

          {trace.flashSeenAt && !trace.confirmedAt && (
            <div className="tx-result">
              <span className="tx-result-live">
                Transaction visible in flashblock! Standard block still building...
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

function Panel({
  title,
  interval,
  type,
  state,
  pulse,
}: {
  title: string;
  interval: string;
  type: "flash" | "standard";
  state: PanelState;
  pulse: boolean;
}) {
  const { current, events, updateCount } = state;
  const isFlash = type === "flash";

  const gasPercent =
    current && current.gasLimit > 0
      ? Math.round((current.gasUsed / current.gasLimit) * 100)
      : 0;

  return (
    <div className={`panel ${type} ${pulse ? "pulse" : ""}`}>
      <div className="panel-header">
        <div className="panel-header-left">
          <div
            className={`panel-dot ${updateCount > 0 ? "active" : ""} ${isFlash ? "fast" : ""}`}
          />
          <div className="panel-title">{title}</div>
        </div>
        <div className="panel-interval">{interval}</div>
      </div>

      <div className="panel-body">
        {!current ? (
          <div className="waiting">Waiting for data...</div>
        ) : (
          <>
            <div className="block-info">
              <div className="block-field">
                <span className="block-field-label">Block</span>
                <span className="block-field-value">
                  {current.number > 0 ? `#${fmtNum(current.number)}` : "Pending"}
                </span>
              </div>
              <div className="block-field">
                <span className="block-field-label">Transactions</span>
                <span className="block-field-value">
                  {fmtNum(current.txCount)}
                  {isFlash && events.length > 0 && events[0].txDelta > 0 && (
                    <span className="delta">+{events[0].txDelta}</span>
                  )}
                </span>
              </div>
              <div className="block-field">
                <span className="block-field-label">Gas Used</span>
                <span className="block-field-value">{fmtGas(current.gasUsed)}</span>
              </div>
              <div className="block-field">
                <span className="block-field-label">Base Fee</span>
                <span className="block-field-value">
                  {current.baseFeePerGas > 0
                    ? (current.baseFeePerGas / 1e9).toFixed(2) + " gwei"
                    : "--"}
                </span>
              </div>
            </div>

            <div className="gas-bar-container">
              <div className="gas-bar-label">
                <span>Gas</span>
                <span>
                  {fmtGas(current.gasUsed)} / {fmtGas(current.gasLimit)} ({gasPercent}%)
                </span>
              </div>
              <div className="gas-bar">
                <div className={`gas-bar-fill ${type}`} style={{ width: `${gasPercent}%` }} />
              </div>
            </div>

            <div className="feed-label">
              {isFlash ? "Flashblock Updates" : "Block Confirmations"}
            </div>
            <div className="event-feed">
              {events.map((evt) => (
                <FeedItem key={evt.id} event={evt} type={type} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Feed Item
// ---------------------------------------------------------------------------

function FeedItem({ event, type }: { event: FeedEvent; type: "flash" | "standard" }) {
  const timeStr = new Date(event.time).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 1,
  } as Intl.DateTimeFormatOptions);

  const isFlash = type === "flash";

  let text: string;
  if (event.isNewBlock) {
    text = `New block #${fmtNum(event.blockNumber)}`;
  } else if (isFlash) {
    text =
      event.txDelta > 0
        ? `+${event.txDelta} txns (#${fmtNum(event.blockNumber)})`
        : `${event.txCount} txns (#${fmtNum(event.blockNumber)})`;
  } else {
    text = `#${fmtNum(event.blockNumber)} - ${event.txCount} txns`;
  }

  return (
    <div className={`feed-item ${event.isNewBlock ? "new-block" : type}`}>
      <div className="feed-item-text">
        <span>{timeStr}</span>
        <span>{text}</span>
      </div>
      <span className="feed-item-latency">{event.latency}ms</span>
    </div>
  );
}
