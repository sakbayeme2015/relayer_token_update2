const { ethers } = require("ethers");
const readline = require("readline-sync");
const express = require("express");

// =========================================================
// CONFIG — fill in your values here
// =========================================================
const CONFIG = {
  RPC_URL:           "https://optimism-mainnet.infura.io/v3/YOUR_INFURA_KEY_HERE",
  PRIVATE_KEY:       "YOUR_PRIVATE_KEY_HERE",
  CONTRACT_ADDRESS:  "YOUR_CONTRACT_ADDRESS_HERE",
  TOKEN_IMAGE_URL:   "https://raw.githubusercontent.com/sakbayeme2015/token-asset2/main/0x94b008aa00579c1307b0ef2c499ad98a8ce58e58.png",
  WEB_PORT:          3000,
  TX_CONFIRMATIONS:  1,
  RETRY_ATTEMPTS:    3,
  RETRY_DELAY_MS:    2000,
};

// =========================================================
// VALIDATION
// =========================================================
function validateConfig() {
  const errors = [];

  if (!CONFIG.RPC_URL || CONFIG.RPC_URL.includes("YOUR_INFURA_KEY_HERE"))
    errors.push("RPC_URL is not set. Replace 'YOUR_INFURA_KEY_HERE' with your actual Infura (or other) RPC URL.");

  if (!CONFIG.PRIVATE_KEY || CONFIG.PRIVATE_KEY === "YOUR_PRIVATE_KEY_HERE")
    errors.push("PRIVATE_KEY is not set. Replace 'YOUR_PRIVATE_KEY_HERE' with your wallet private key.");

  if (!CONFIG.CONTRACT_ADDRESS || CONFIG.CONTRACT_ADDRESS === "YOUR_CONTRACT_ADDRESS_HERE")
    errors.push("CONTRACT_ADDRESS is not set. Replace 'YOUR_CONTRACT_ADDRESS_HERE' with the deployed contract address.");

  if (
    CONFIG.PRIVATE_KEY &&
    CONFIG.PRIVATE_KEY !== "YOUR_PRIVATE_KEY_HERE" &&
    !/^(0x)?[0-9a-fA-F]{64}$/.test(CONFIG.PRIVATE_KEY)
  )
    errors.push("PRIVATE_KEY appears malformed. Expected a 64-character hex string (with or without 0x prefix).");

  if (
    CONFIG.CONTRACT_ADDRESS &&
    CONFIG.CONTRACT_ADDRESS !== "YOUR_CONTRACT_ADDRESS_HERE" &&
    !ethers.isAddress(CONFIG.CONTRACT_ADDRESS)
  )
    errors.push(`CONTRACT_ADDRESS "${CONFIG.CONTRACT_ADDRESS}" is not a valid Ethereum address.`);

  if (errors.length > 0) {
    console.error("\n❌ Configuration errors found:\n");
    errors.forEach((e) => console.error(`   • ${e}`));
    console.error("\nPlease fix the above errors in the CONFIG block at the top of this file.\n");
    process.exit(1);
  }
}

// =========================================================
// ABI
// =========================================================
const ABI = [
  // Read
  "function marketCap() view returns (uint256)",
  "function balanceOfUSD(address user) view returns (uint256)",
  "function usdPrice() view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  // Write
  "function oracleSwapETHToUSD(address to, string ref) payable",
  "function mint(address account, uint256 amount, string ref)",
  "function transferWithRefAndUSD(address to, uint256 amount, string ref)",
  "function setUsdPrice(uint256 newPrice)",
  "function bridgeToL2(uint256 amount, uint256 targetChainId, address recipient, string ref)",
  "function bridgeFromL2(address recipient, uint256 amount, uint256 sourceChainId, uint256 sourceBurnId, string ref)",
  // Events
  "event OracleSwapSettled(address indexed user, uint256 ethWei, uint256 tokenAmount, uint256 fiatValue, uint256 settlementId)",
  "event MintedInUSD(address indexed account, uint256 tokenAmount, uint256 usdValue)",
  "event Burned(address indexed from, uint256 amount, uint256 burnId)",
  "event BroadcastExecuted(address indexed from, address indexed to, uint256 amount, string ref, uint256 timestamp)",
];

// =========================================================
// PROVIDER & CONTRACT
// =========================================================
let provider, wallet, contract;

function initEthers() {
  provider = new ethers.JsonRpcProvider(CONFIG.RPC_URL);
  wallet   = new ethers.Wallet(CONFIG.PRIVATE_KEY, provider);
  contract = new ethers.Contract(CONFIG.CONTRACT_ADDRESS, ABI, wallet);
  console.log(`\n✅ Connected — owner account: ${wallet.address}\n`);
}

// =========================================================
// HELPERS
// =========================================================

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatUSD(raw) {
  return `$${(Number(raw) / 1_000_000).toFixed(6)}`;
}

function formatTokens(raw, symbol = "USDT") {
  return `${(Number(raw) / 1_000_000).toFixed(6)} ${symbol}`;
}

async function printUsdBalance(account) {
  try {
    const balance = await contract.balanceOfUSD(account);
    console.log(`   💰 Wallet Value: ${formatUSD(balance)}`);
    return balance;
  } catch (e) {
    console.warn(`⚠️  Could not fetch balanceOfUSD: ${e.message}`);
    return null;
  }
}

async function withRetry(fn, attempts = CONFIG.RETRY_ATTEMPTS, delayMs = CONFIG.RETRY_DELAY_MS) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (i < attempts) {
        console.warn(`   ⚠️  Attempt ${i}/${attempts} failed: ${e.message}. Retrying in ${delayMs}ms…`);
        await sleep(delayMs);
        delayMs *= 2;
      }
    }
  }
  throw lastError;
}

function askPositiveNumber(prompt) {
  while (true) {
    const raw   = readline.question(prompt).trim();
    const value = parseFloat(raw);
    if (!isNaN(value) && value > 0) return value;
    console.log("   ❌ Please enter a valid positive number.");
  }
}

function askString(prompt) {
  while (true) {
    const value = readline.question(prompt).trim();
    if (value.length > 0) return value;
    console.log("   ❌ Value cannot be empty.");
  }
}

function askAddress(prompt) {
  while (true) {
    const value = readline.question(prompt).trim();
    if (ethers.isAddress(value)) return value;
    console.log("   ❌ Not a valid Ethereum address. Try again.");
  }
}

async function sendAndWait(txPromise) {
  let tx;
  try {
    tx = await txPromise;
  } catch (e) {
    const reason =
      e.reason ||
      e.shortMessage ||
      (e.data ? contract.interface.parseError(e.data)?.name : null) ||
      e.message;
    throw new Error(`Transaction reverted before broadcast: ${reason}`);
  }

  console.log(`   ⏳ TX sent: ${tx.hash}`);
  const receipt = await tx.wait(CONFIG.TX_CONFIRMATIONS);

  if (!receipt || receipt.status === 0) {
    throw new Error(`Transaction mined but reverted. Hash: ${tx.hash}`);
  }

  console.log(`   ✅ Confirmed in block #${receipt.blockNumber} (gas used: ${receipt.gasUsed.toLocaleString()})`);
  return receipt;
}

// =========================================================
// ACTIONS
// =========================================================

async function swapEthToUsd() {
  console.log("\n--- Swap ETH → USDT ---");
  const ethAmount = askPositiveNumber("ETH amount to swap: ");
  const ref       = CONFIG.TOKEN_IMAGE_URL;

  await printUsdBalance(wallet.address);

  await withRetry(async () => {
    const receipt = await sendAndWait(
      contract.oracleSwapETHToUSD(wallet.address, ref, {
        value: ethers.parseEther(ethAmount.toString()),
      })
    );

    console.log("\n   🧾 Settlement Details:");
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog(log);
        if (parsed?.name === "OracleSwapSettled") {
          console.log(`      Tokens Minted : ${formatTokens(parsed.args.tokenAmount)}`);
          console.log(`      Fiat Value    : ${formatUSD(parsed.args.fiatValue)}`);
        }
      } catch (_) {}
    }
  });

  await printUsdBalance(wallet.address);
}

async function mintUsd() {
  console.log("\n--- Mint USDT ---");
  const humanAmount = askPositiveNumber("USD amount to mint (e.g. 50): ");
  const amount      = ethers.parseUnits(humanAmount.toString(), 6);

  await withRetry(async () => {
    await sendAndWait(contract.mint(wallet.address, amount, CONFIG.TOKEN_IMAGE_URL));
  });

  console.log("   ✅ Mint complete.");
  await printUsdBalance(wallet.address);
}

async function transferUsd() {
  console.log("\n--- Transfer USDT ---");
  const recipient   = askAddress("Recipient address: ");
  const humanAmount = askPositiveNumber("USD amount to transfer: ");
  const ref         = askString("Reference string: ");
  const amount      = ethers.parseUnits(humanAmount.toString(), 6);

  await withRetry(async () => {
    await sendAndWait(contract.transferWithRefAndUSD(recipient, amount, ref));
  });

  console.log("   ✅ Transfer complete.");
}

async function showMarketInfo() {
  console.log("\n--- Market Info ---");
  try {
    const [mc, price, symbol, decimals] = await Promise.all([
      contract.marketCap(),
      contract.usdPrice(),
      contract.symbol(),
      contract.decimals(),
    ]);
    console.log(`   Symbol        : ${symbol}`);
    console.log(`   Decimals      : ${decimals}`);
    console.log(`   Internal Price: ${formatUSD(price)}`);
    console.log(`   Market Cap    : ${formatUSD(mc)}`);
  } catch (e) {
    console.error(`   ❌ Error fetching market info: ${e.message}`);
  }
}

async function setUsdPrice() {
  console.log("\n--- Set USD Price ---");
  const humanPrice = askPositiveNumber("New USD price (e.g. 1.05): ");
  const newPrice   = ethers.parseUnits(humanPrice.toString(), 6);

  await withRetry(async () => {
    await sendAndWait(contract.setUsdPrice(newPrice));
  });

  console.log(`   ✅ Price updated to $${humanPrice.toFixed(6)}`);
}

async function bridgeToArbitrum() {
  console.log("\n--- Bridge OP → Arbitrum ---");
  const humanAmount = askPositiveNumber("Amount to bridge: ");
  const amount      = ethers.parseUnits(humanAmount.toString(), 6);
  const targetChainId = 42161; // Arbitrum One
  const recipient   = wallet.address;
  const ref         = "BRIDGE_OP_TO_ARB";

  await withRetry(async () => {
    const receipt = await sendAndWait(
      contract.bridgeToL2(amount, targetChainId, recipient, ref)
    );
    console.log(`   ✅ Bridge initiated. Check Burned events in tx ${receipt.hash}.`);
  });
}

// =========================================================
// WEB DASHBOARD
// =========================================================
function startWebDashboard() {
  const app         = express();
  const CHAIN_ID_HEX = "0xa"; // Optimism chainId 10

  const FRONTEND_ABI = JSON.stringify([
    "function balanceOf(address) view returns (uint256)",
    "function balanceOfUSD(address) view returns (uint256)",
    "function usdPrice() view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function marketCap() view returns (uint256)",
    "function oracleSwapETHToUSD(address to, string ref) payable",
    "function mint(address account, uint256 amount, string ref)",
    "function transferWithRefAndUSD(address to, uint256 amount, string ref)",
    "event OracleSwapSettled(address indexed user, uint256 ethWei, uint256 tokenAmount, uint256 fiatValue, uint256 settlementId)",
    "event MintedInUSD(address indexed account, uint256 tokenAmount, uint256 usdValue)",
  ]);

  app.get("/health", (_req, res) => res.json({ status: "ok", timestamp: Date.now() }));

  app.get("/", (_req, res) => {
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>USDT Portal</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Syne:wght@600;700;800&display=swap" rel="stylesheet">
  <script src="https://cdnjs.cloudflare.com/ajax/libs/ethers/6.7.0/ethers.umd.min.js"></script>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --bg: #0b0e14; --surface: #13171f; --border: #1e2530;
      --accent: #00e5c0; --accent2: #6c63ff; --warn: #f0a500;
      --danger: #e84040; --success: #00e5c0; --text: #e8ecf0; --muted: #6b7280;
      --font-display: 'Syne', sans-serif; --font-mono: 'DM Mono', monospace;
      --radius: 12px; --transition: 0.2s ease;
    }
    body {
      background: var(--bg); color: var(--text); font-family: var(--font-mono);
      min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    body::before {
      content: ''; position: fixed; inset: 0; opacity: 0.4; pointer-events: none; z-index: 0;
      background-image: linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px);
      background-size: 40px 40px;
    }
    .shell { position: relative; z-index: 1; width: 100%; max-width: 480px; display: flex; flex-direction: column; gap: 16px; }
    .card  { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 24px; }

    /* Header */
    .header { display: flex; align-items: center; gap: 16px; margin-bottom: 20px; }
    .logo-wrap { position: relative; }
    .logo { width: 52px; height: 52px; border-radius: 50%; border: 2px solid var(--accent); box-shadow: 0 0 16px rgba(0,229,192,.3); }
    .logo-dot { position: absolute; bottom: 2px; right: 2px; width: 10px; height: 10px; border-radius: 50%; background: var(--danger); border: 2px solid var(--surface); transition: background var(--transition); }
    .logo-dot.online { background: var(--success); }
    .header-text h1 { font-family: var(--font-display); font-size: 1.4rem; font-weight: 800; color: var(--text); letter-spacing: -0.5px; }
    .header-text p  { font-size: 0.72rem; color: var(--muted); margin-top: 2px; }

    /* Stats */
    .stats { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin-bottom: 20px; }
    .stat  { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
    .stat-label { font-size: 0.65rem; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; margin-bottom: 6px; }
    .stat-value { font-size: 0.9rem; font-weight: 500; color: var(--accent); }

    /* Balance */
    .balance-block {
      background: linear-gradient(135deg, #0f1820 0%, #0b1420 100%);
      border: 1px solid var(--border); border-radius: 8px; padding: 20px; margin-bottom: 20px; text-align: center;
    }
    .balance-token { font-family: var(--font-display); font-size: 2rem; font-weight: 800; color: var(--text); line-height: 1; }
    .balance-fiat  { font-size: 0.85rem; color: var(--muted); margin-top: 6px; }

    /* Wallet chip */
    .wallet-chip {
      display: inline-flex; align-items: center; gap: 8px; font-size: 0.72rem;
      background: var(--bg); border: 1px solid var(--border); border-radius: 99px;
      padding: 5px 12px; color: var(--muted); margin-top: 10px; cursor: default;
    }
    .wallet-chip .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--danger); }
    .wallet-chip.connected .dot { background: var(--success); }
    .wallet-chip.connected { color: var(--text); }

    /* Buttons */
    .btn {
      display: block; width: 100%; padding: 13px 20px; border: none; border-radius: var(--radius);
      font-family: var(--font-mono); font-size: 0.85rem; font-weight: 500; cursor: pointer;
      transition: opacity var(--transition), transform var(--transition); letter-spacing: .03em;
    }
    .btn:active   { transform: scale(0.98); }
    .btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .btn-primary  { background: var(--accent);  color: #000; }
    .btn-outline  { background: transparent; border: 1px solid var(--accent); color: var(--accent); }
    .btn-mint     { background: var(--accent2); color: #fff; }
    .btn-swap     { background: var(--warn);    color: #000; }
    .btn-transfer { background: #1e2530; color: var(--text); border: 1px solid var(--border); }
    .btn:hover:not(:disabled) { opacity: 0.85; }

    /* Actions panel */
    .actions { display: none; flex-direction: column; gap: 12px; }
    .actions.visible { display: flex; }
    .action-group { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 16px; }
    .action-group h3 { font-family: var(--font-display); font-size: 0.8rem; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; margin-bottom: 12px; }

    input[type="number"], input[type="text"] {
      display: block; width: 100%; padding: 11px 14px;
      background: var(--surface); border: 1px solid var(--border); border-radius: 8px;
      color: var(--text); font-family: var(--font-mono); font-size: 0.85rem; margin-bottom: 10px;
      outline: none; transition: border-color var(--transition);
    }
    input:focus { border-color: var(--accent); }

    /* Status */
    .status-box { border-radius: 8px; padding: 12px 14px; font-size: 0.8rem; line-height: 1.5; min-height: 44px; word-break: break-all; }
    .status-idle    { background: var(--bg);    border: 1px solid var(--border); color: var(--muted); }
    .status-loading { background: #1a1a00;      border: 1px solid #4d4d00;     color: var(--warn);    }
    .status-success { background: #001a14;      border: 1px solid #004d38;     color: var(--success); }
    .status-error   { background: #1a0000;      border: 1px solid #4d0000;     color: var(--danger);  }

    .tx-link { display: inline-block; margin-top: 6px; font-size: 0.75rem; color: var(--accent); text-decoration: none; }
    .tx-link:hover { text-decoration: underline; }
    .row { display: flex; gap: 10px; }
    .row .btn { flex: 1; }
  </style>
</head>
<body>
<div class="shell">

  <div class="card">
    <div class="header">
      <div class="logo-wrap">
        <img src="${CONFIG.TOKEN_IMAGE_URL}" class="logo" alt="USDT">
        <div class="logo-dot" id="statusDot"></div>
      </div>
      <div class="header-text">
        <h1>USDT Portal</h1>
        <p>Optimism Mainnet · ERC-20</p>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><div class="stat-label">Peg Price</div><div class="stat-value" id="pegPrice">—</div></div>
      <div class="stat"><div class="stat-label">Market Cap</div><div class="stat-value" id="marketCap">—</div></div>
      <div class="stat"><div class="stat-label">Network</div><div class="stat-value" style="color:var(--text)">OP</div></div>
    </div>

    <div class="balance-block">
      <div class="balance-token" id="tokenBal">— USDT</div>
      <div class="balance-fiat" id="fiatBal">Connect wallet to see balance</div>
      <div>
        <span class="wallet-chip" id="walletChip">
          <span class="dot"></span>
          <span id="walletAddr">Not connected</span>
        </span>
      </div>
    </div>

    <div class="row">
      <button class="btn btn-primary" id="connectBtn" onclick="connectWallet()">Connect Wallet</button>
      <button class="btn btn-outline" onclick="addToMetaMask()">+ Add Token</button>
    </div>
  </div>

  <div class="actions" id="actionsPanel">
    <div class="action-group">
      <h3>Mint USDT</h3>
      <input type="number" id="mintAmount" placeholder="Amount (e.g. 100)" min="0.000001" step="any">
      <button class="btn btn-mint" onclick="executeMint()">Execute Mint</button>
    </div>

    <div class="action-group">
      <h3>Swap ETH → USDT</h3>
      <input type="number" id="swapAmount" placeholder="ETH amount (e.g. 0.01)" min="0.000001" step="any">
      <button class="btn btn-swap" onclick="executeSwap()">Execute Swap</button>
    </div>

    <div class="action-group">
      <h3>Transfer USDT</h3>
      <input type="text"   id="transferTo"     placeholder="Recipient address (0x...)">
      <input type="number" id="transferAmount" placeholder="Amount to send" min="0.000001" step="any">
      <input type="text"   id="transferRef"    placeholder="Reference string">
      <button class="btn btn-transfer" onclick="executeTransfer()">Send Transfer</button>
    </div>
  </div>

  <div class="status-box status-idle" id="statusBox">Waiting for wallet connection…</div>

</div>

<script>
  const ADDR     = "${CONFIG.CONTRACT_ADDRESS}";
  const CHAIN_ID = "${CHAIN_ID_HEX}";
  const DECIMALS = 6;
  const IMG      = "${CONFIG.TOKEN_IMAGE_URL}";
  const ABI      = ${FRONTEND_ABI};
  const OP_SCAN  = "https://optimistic.etherscan.io/tx/";

  let provider, signer, contract, userAddr;
  let pegPrice    = 1.0;
  let isRefreshing = false;

  function setStatus(html, type = "idle") {
    const box = document.getElementById("statusBox");
    box.innerHTML  = html;
    box.className  = "status-box status-" + type;
  }

  function parsePositive(id, label) {
    const v = parseFloat(document.getElementById(id).value);
    if (isNaN(v) || v <= 0) { setStatus(\`❌ \${label} must be a positive number.\`, "error"); return null; }
    return v;
  }
  function parseAddress(id, label) {
    const v = document.getElementById(id).value.trim();
    if (!ethers.isAddress(v)) { setStatus(\`❌ \${label} is not a valid Ethereum address.\`, "error"); return null; }
    return v;
  }
  function parseNonEmpty(id, label) {
    const v = document.getElementById(id).value.trim();
    if (!v) { setStatus(\`❌ \${label} cannot be empty.\`, "error"); return null; }
    return v;
  }

  function txLink(hash) {
    return \`<br><a class="tx-link" href="\${OP_SCAN}\${hash}" target="_blank" rel="noopener">View on Etherscan ↗</a>\`;
  }

  async function sendTx(txPromise, label) {
    setStatus(\`⏳ Approve \${label} in MetaMask…\`, "loading");
    let tx;
    try {
      tx = await txPromise;
    } catch (e) {
      setStatus(\`❌ \${label} cancelled or rejected: \${e.shortMessage || e.message}\`, "error");
      return null;
    }
    setStatus(\`⏳ \${label} sent. Waiting for confirmation…\${txLink(tx.hash)}\`, "loading");
    try {
      const receipt = await tx.wait(1);
      if (!receipt || receipt.status === 0) throw new Error("Transaction reverted on-chain.");
      return receipt;
    } catch (e) {
      setStatus(\`❌ \${label} failed on-chain: \${e.message}\${txLink(tx.hash)}\`, "error");
      return null;
    }
  }

  async function connectWallet() {
    if (!window.ethereum) { setStatus("❌ MetaMask is not installed.", "error"); return; }

    try {
      provider = new ethers.BrowserProvider(window.ethereum);
      await provider.send("eth_requestAccounts", []);
      signer   = await provider.getSigner();
      userAddr = await signer.getAddress();
    } catch (e) {
      setStatus("❌ Wallet connection rejected: " + (e.shortMessage || e.message), "error");
      return;
    }

    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_ID }] });
    } catch (e) {
      setStatus("❌ Please switch your wallet to the Optimism network and reconnect.", "error");
      return;
    }

    contract = new ethers.Contract(ADDR, ABI, signer);

    const short = userAddr.slice(0, 6) + "…" + userAddr.slice(-4);
    document.getElementById("walletAddr").textContent = short;
    document.getElementById("walletChip").classList.add("connected");
    document.getElementById("statusDot").classList.add("online");
    document.getElementById("connectBtn").textContent = "Reconnect";
    document.getElementById("actionsPanel").classList.add("visible");

    setStatus("✅ Wallet connected: " + userAddr, "success");
    await refreshData();

    setInterval(refreshData, 30_000);
    window.ethereum.on("accountsChanged", () => window.location.reload());
    window.ethereum.on("chainChanged",    () => window.location.reload());
  }

  async function refreshData() {
    if (!contract || isRefreshing) return;
    isRefreshing = true;
    try {
      const [rawBal, rawPrice, rawMC] = await Promise.all([
        contract.balanceOf(userAddr),
        contract.usdPrice(),
        contract.marketCap(),
      ]);

      const bal  = Number(ethers.formatUnits(rawBal, DECIMALS));
      pegPrice   = Number(rawPrice) / 1_000_000;
      const mc   = Number(rawMC)   / 1_000_000;
      const fiat = bal * pegPrice;

      document.getElementById("tokenBal").textContent  = bal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 }) + " USDT";
      document.getElementById("fiatBal").textContent   = "≈ \$" + fiat.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " USD";
      document.getElementById("pegPrice").textContent  = "\$" + pegPrice.toFixed(4);
      document.getElementById("marketCap").textContent = "\$" + mc.toLocaleString("en-US", { maximumFractionDigits: 0 });
    } catch (e) {
      console.warn("refreshData error:", e.message);
    } finally {
      isRefreshing = false;
    }
  }

  async function executeMint() {
    const amt = parsePositive("mintAmount", "Mint amount");
    if (!amt) return;

    const amountWei = ethers.parseUnits(amt.toString(), DECIMALS);
    const receipt   = await sendTx(contract.mint(userAddr, amountWei, IMG), "Mint");
    if (!receipt) return;

    const fiat = amt * pegPrice;
    setStatus(\`✅ <b>Mint successful!</b><br>Minted: \${amt.toLocaleString()} USDT ≈ \$\${fiat.toFixed(2)} USD\${txLink(receipt.hash)}\`, "success");
    document.getElementById("mintAmount").value = "";
    await refreshData();
  }

  async function executeSwap() {
    const eth = parsePositive("swapAmount", "ETH amount");
    if (!eth) return;

    const receipt = await sendTx(
      contract.oracleSwapETHToUSD(userAddr, IMG, { value: ethers.parseEther(eth.toString()) }),
      "Swap"
    );
    if (!receipt) return;

    let minted = 0, fiatVal = 0;
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog(log);
        if (parsed?.name === "OracleSwapSettled") {
          minted  = Number(parsed.args.tokenAmount) / 1_000_000;
          fiatVal = Number(parsed.args.fiatValue)   / 1_000_000;
        }
      } catch (_) {}
    }

    const detail = minted > 0
      ? \`Received: \${minted.toLocaleString()} USDT ≈ \$\${fiatVal.toFixed(2)} USD\`
      : "Balance updated.";
    setStatus(\`✅ <b>Swap successful!</b><br>\${detail}\${txLink(receipt.hash)}\`, "success");
    document.getElementById("swapAmount").value = "";
    await refreshData();
  }

  async function executeTransfer() {
    const to  = parseAddress("transferTo",     "Recipient address"); if (!to)  return;
    const amt = parsePositive("transferAmount", "Transfer amount");  if (!amt) return;
    const ref = parseNonEmpty("transferRef",    "Reference");        if (!ref) return;

    const amountWei = ethers.parseUnits(amt.toString(), DECIMALS);
    const receipt   = await sendTx(contract.transferWithRefAndUSD(to, amountWei, ref), "Transfer");
    if (!receipt) return;

    setStatus(
      \`✅ <b>Transfer successful!</b><br>Sent \${amt.toLocaleString()} USDT to \${to.slice(0,6)}…\${to.slice(-4)}\${txLink(receipt.hash)}\`,
      "success"
    );
    document.getElementById("transferTo").value     = "";
    document.getElementById("transferAmount").value = "";
    document.getElementById("transferRef").value    = "";
    await refreshData();
  }

  async function addToMetaMask() {
    if (!window.ethereum) { setStatus("❌ MetaMask is not installed.", "error"); return; }
    try {
      await window.ethereum.request({
        method: "wallet_watchAsset",
        params: { type: "ERC20", options: { address: ADDR, symbol: "USDT", decimals: DECIMALS, image: IMG } },
      });
      setStatus("✅ USDT added to MetaMask.", "success");
    } catch (e) {
      setStatus("❌ Failed to add token: " + e.message, "error");
    }
  }
</script>
</body>
</html>`);
  });

  app.listen(CONFIG.WEB_PORT, () => {
    console.log(`\n${"=".repeat(52)}`);
    console.log(`🚀  Web Dashboard: http://localhost:${CONFIG.WEB_PORT}`);
    console.log(`❤️   Health Check:  http://localhost:${CONFIG.WEB_PORT}/health`);
    console.log(`${"=".repeat(52)}\n`);
  });
}

// =========================================================
// MAIN MENU
// =========================================================
const MENU = `
╔══════════════════════════════╗
║       USDT Admin CLI         ║
╠══════════════════════════════╣
║  1) Swap ETH → USDT          ║
║  2) Mint USDT                ║
║  3) Transfer USDT            ║
║  4) Market Info              ║
║  5) Set USD Price            ║
║  6) Bridge OP → Arbitrum     ║
║  7) Start Web Dashboard      ║
║  0) Exit                     ║
╚══════════════════════════════╝
`;

async function main() {
  validateConfig();
  initEthers();

  while (true) {
    console.log(MENU);
    const choice = readline.question("Select option: ").trim();

    switch (choice) {
      case "1": await swapEthToUsd();     break;
      case "2": await mintUsd();          break;
      case "3": await transferUsd();      break;
      case "4": await showMarketInfo();   break;
      case "5": await setUsdPrice();      break;
      case "6": await bridgeToArbitrum(); break;
      case "7":
        startWebDashboard();
        await new Promise(() => {}); // keep process alive
        break;
      case "0":
        console.log("👋 Goodbye.");
        process.exit(0);
      default:
        console.log("❌ Invalid choice. Please enter 0–7.");
    }
  }
}

main().catch((e) => {
  console.error("\n💥 Fatal error:", e.message);
  process.exit(1);
});
