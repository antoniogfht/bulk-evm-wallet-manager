# EVM Bulk Wallet Manager

Runs on your own Windows computer, or in your browser, and manages **tens of thousands of wallets** on EVM networks such as Ethereum, BNB Smart Chain, Base or Arbitrum: read balances, collect tokens or coins from many wallets into one, fund gas automatically and sweep the leftover coins back.

It is a separate version of EVM Multi-Wallet Manager 2.0.1. The difference is the token portfolio: a scan reads **only the coin of the selected network, a short list of built-in tokens and the token contracts you enter**. It does not search for other tokens, so it stays quick with very long wallet lists.

Website: <https://bulk-evm-wallet-manager.pages.dev/>.

Web version: <https://bulk-evm-wallet-manager.pages.dev/app/>. It works with **real networks**, so every transaction uses real assets.

Hướng dẫn tiếng Việt: [docs/vi/getting-started.md](docs/vi/getting-started.md).

> [!IMPORTANT]
> **Legal notice.** This software is free and open source under the [MIT License](LICENSE). You use it at your own risk. It comes with no warranty of any kind. You are responsible for your private keys, your wallets and every transaction you approve. Please read [DISCLAIMER.md](DISCLAIMER.md) before you use this software with anything of value.

> [!WARNING]
> **Blockchain transactions cannot be reversed.** The automated tests run on a simulated chain and use no real money, and the source code has not been audited by an independent security firm. Start with `DEMO.bat`, then a test network, then one wallet with a small amount. Do this again for every network you use.

## Contents

- [Features](#features)
- [Networks](#networks)
- [Speed](#speed)
- [How it works](#how-it-works)
- [System requirements](#system-requirements)
- [Installation and Windows setup](#installation-and-windows-setup)
- [Using the app](#using-the-app)
- [Configuration](#configuration)
- [Security](#security)
- [Privacy](#privacy)
- [Known limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Contributing](#contributing)
- [License and disclaimer](#license-and-disclaimer)

## Features

| Area | What it does |
| --- | --- |
| Wallets | Import up to 100,000 wallets at once, as private keys or seed phrases, from a text box, TXT or CSV, derive the addresses, find duplicates, label, search, export addresses and balances |
| Networks | Choose one of 13 main networks on the Dashboard, or add any other EVM network by its RPC |
| Balances | Read the coin and up to 200 token contracts per network, on-chain through Multicall3, with 1,000 reads in one request. Reference prices in USD |
| Batch transfers | Send the coin of the network or one token (ERC-20, BEP-20) from many wallets to one destination: full balance, fixed amount, or only wallets above a minimum |
| Gas funding | A separate *Master Gas Wallet* sends each source wallet only the coins it is missing for gas |
| Sweep | Returns the leftover coins to the Master Gas Wallet. On most networks the source wallet ends at exactly 0 |
| Monitoring | Tracks every transaction by hash, keeps a history with block explorer links, exports CSV and Excel |
| Recovery | After a crash or a power cut, checks the blockchain first and continues only when you click **Resume** |
| Languages | English (default) and Vietnamese |

## Networks

You choose the network on the Dashboard. Wallets are shared by all networks, because one private key has the same address everywhere. Balances, tokens, gas settings and prices are kept per network.

| Built in | Coin | After a sweep the wallet has |
| --- | --- | --- |
| BNB Smart Chain, Ethereum, Polygon, Avalanche, Linea, Gnosis, Celo, Sonic | BNB, ETH, POL, AVAX, ETH, XDAI, CELO, S | exactly 0 |
| Base, OP Mainnet, opBNB, Scroll | ETH, ETH, BNB, ETH | a tiny remainder, because the fee for layer 1 is known only after sending |
| Arbitrum One | ETH | a tiny remainder, because the gas of a transfer changes all the time |
| BNB Smart Chain Testnet, Ethereum Sepolia (Windows app only) | tBNB, ETH | exactly 0 |

**Other networks:** click **Add network** on the Dashboard. Search the list of about 700 public networks that comes with the app, or enter the URL of an RPC. The app reads the chain ID from the RPC, finds out how the network charges fees and refuses it if the fees cannot be predicted. Mantle and networks built like ZKsync are refused for this reason.

How this was tested: small complete batches ran on a local copy of each of the 13 main networks with real token contracts, and balances were read from all 15 built-in networks. A batch of 15,000 wallets was started and cancelled on a simulated chain, but none of that size ran to its end. For networks you add yourself, only the fees of about 20 popular ones were compared with real transactions. No test used real money. Start with one wallet and a small amount on every network that is new to you.

## Speed

Measured in December 2026 on one computer with the Windows app, using random wallets and 15 requests per second to each RPC:

| Task | Time |
| --- | --- |
| Check and import 30,000 keys | about 2 to 4 seconds, with or without an encrypted vault |
| Check 30,000 seed phrases with one wallet each | about 30 seconds, and the same again for the import. 30,000 wallets of a single phrase take about 3 seconds |
| Read 30,000 wallets on public RPCs (coin and 3 tokens) | 6 to 16 seconds, depending on the network |
| Preview of a transfer from 15,000 wallets (simulated chain) | about 40 seconds |
| Run a batch with funding and sweep (simulated chain) | with 20 parallel wallets: about 0.7 wallets per second with 3 RPCs at 15 requests per second, 0.5 with one, and 1.7 with one RPC at 200 requests per second |

A batch is slow because every wallet needs up to three transactions, one after another, and about 30 requests to the RPCs. At 0.7 wallets per second, 10,000 wallets take about 4 hours. The default of 3 parallel wallets is much slower (about 0.2 per second): set 20 for a large batch. If you have your own RPC with a higher limit, raise **Limit per RPC** in Settings to match it. On a real network the time also depends on its block time and on how reliable the public RPCs are.

## How it works

```text
Browser tab  ──HTTP on 127.0.0.1──▶  Node.js process  ──HTTPS──▶  RPC endpoints of the network
(React)                              (Fastify)        ──HTTPS──▶  price data sources
                                         │
                                         ├─ RAM: private keys, used only to sign
                                         └─ data/app.db: addresses, balances, history,
                                            and an encrypted vault if you create one
```

There is no hosted backend and no user account. The server listens on `127.0.0.1` only.

| Part | Choice | Reason |
| --- | --- | --- |
| Backend | Node.js, TypeScript, Fastify | Node.js 24+ runs TypeScript directly, no build step |
| Blockchain | viem, @noble/curves | Strict types, BigInt throughout |
| Database | SQLite built into Node.js (`node:sqlite`) | No native module to compile on Windows |
| Interface | React, Vite, Tailwind CSS, Lucide icons | Few dependencies in an app that holds private keys |
| Transactions | Legacy (type 0) with chain ID | Every EVM network accepts them, and the gas price paid equals the one calculated, so a sweep can end at exactly 0 |
| Tests | Vitest, Anvil | Integration tests run against a real EVM on your computer |

### The web version

The web version is the same interface and the same core. Instead of Node.js, the core runs in a Web Worker inside your browser:

```text
Browser tab  ──messages──▶  Web Worker (same core)  ──HTTPS──▶  RPC endpoints of the network
                                 │
                                 ├─ memory: private keys, used only to sign
                                 └─ private file storage of the browser: the same database
```

- It works with the 13 main networks above. Test networks are only in the Windows app.
- **A network of your own** needs your permission first. Normally the page may contact only a fixed list of servers. After you allow it, the page may contact any https address, until you turn that off in Settings. The RPC must accept requests from web pages.
- It has been tested on simulated chains, not with real money, and with an import check of 3,000 keys. For tens of thousands of wallets, use the Windows app.
- The website only delivers files. It receives no keys, addresses or balances.
- One tab at a time can use the wallets. Keep it open during a batch. After a crash, open the page again, load the keys and click **Resume**.
- Clearing the browser data deletes the wallet list, the history and the vault.
- It has been tested in Google Chrome only.

The Windows app is the safer choice, see [SECURITY.md](SECURITY.md#the-web-version).

## System requirements

- Windows 11. Other systems have not been tested: the start scripts are `.bat` files and the test node is the Windows build.
- [Node.js](https://nodejs.org) 24 or later. Development and tests use Node.js 26.
- For long lists, about 1 GB of free memory. An SSD is recommended.
- Google Chrome is recommended. Without it, the default browser is opened.
- Internet access for the first installation, for RPC calls and for prices.

## Installation and Windows setup

1. Install Node.js 24 or later from [nodejs.org](https://nodejs.org), or run this command in Terminal:

   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```

2. Get the source code:

   ```powershell
   git clone https://github.com/antoniogfht/bulk-evm-wallet-manager.git
   ```

   If Windows shows a SmartScreen warning for the `.bat` files, read them first: each is a short text file that starts Node.js.

3. Run the app:

| Task | How |
| --- | --- |
| Open the app | Double-click `START.bat`. The browser opens `http://localhost:3200` |
| Close the app | Double-click `STOP.bat` |
| Try it without real money | Double-click `DEMO.bat`. The address is `http://localhost:3300` |

The first start installs the libraries pinned in `package-lock.json` and builds the interface, which takes about a minute. If port 3200 is in use, the app tries 3201, 3202 and so on. Closing the browser tab does **not** stop the app. Use `STOP.bat`.

## Using the app

1. **Try the demo.** `DEMO.bat` starts a simulated chain on your computer and prints sample wallets, a Master Gas Wallet and a destination address. Press Ctrl+C to stop it. The demo data is then deleted.
2. **Choose a network** on the Dashboard, or add your own. The app starts on BNB Smart Chain. The selected network is always shown at the top.
3. **Import wallets** on the Wallets page and compare the addresses with your own records. See [Import wallets](docs/import-wallets.md).
4. **Check the token list** on the Token portfolio page. The main stablecoins of each network are built in. Add the contracts of other tokens you need, and the balances of all wallets are then read. See [RPC setup and tokens](docs/rpc-and-tokens.md).
5. **Set the Master Gas Wallet** on the Gas Manager page. Use a separate wallet with only enough coins for gas, on each network you use. See [Gas funding and sweep](docs/gas-funding-and-sweep.md).
6. **Transfer** on the Batch transfer page: choose the asset, the source wallets and the destination, check the preview, then type the last 6 characters of the destination to confirm. See [Batch transfer](docs/batch-transfer.md).

Private keys stay in RAM by default and are gone when the app closes. To keep the same wallets for next time, create an **encrypted vault** in **Settings → Security**.

Click **Language** (EN / VI) below Settings to switch between English and Vietnamese at any time. CSV and Excel exports use the selected language.

## Configuration

Everything can be changed in the app. If you prefer a file, copy `.env.example` to `.env`, edit it and restart:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3200` | Port of the interface |
| `DATA_DIR` | `data` | Data folder, relative to the app folder |
| `RPC_URLS_<chain ID>` | empty | Your own RPC URLs for a built-in network, separated by commas, for example `RPC_URLS_8453` for Base. `BSC_RPC_URLS` and `BSC_TESTNET_RPC_URLS` still work |
| `CHROME_INCOGNITO` | `0` | `1` opens an incognito window, where extensions are off by default |
| `NO_BROWSER` | `0` | `1` stops the app from opening a browser |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |

Values entered in the app take priority. `.env` is a plain text file: an API key inside an RPC URL is **not** encrypted there, and you must never put a private key in it.

**RPC.** The app includes public RPC endpoints for every built-in network and switches to another one when one fails. If a scan or a batch is too slow or often hits rate limits, add your own in **Settings → Network and RPC**. Every endpoint must return the expected chain ID before it is used. Details: [RPC setup and tokens](docs/rpc-and-tokens.md).

## Security

- Private keys are used only to sign, inside the local Node.js process. They are not sent to an RPC endpoint, a data provider or the project's maintainers.
- Nothing about your keys is written to disk unless you create the encrypted vault (AES-256-GCM, key derived from your password with scrypt).
- The API accepts requests only from its own page on `localhost` and needs a random session token.
- Every batch needs a preview and a separate confirmation. Signed transactions are saved before they are broadcast, so a crash does not lead to a second transfer.

These measures reduce risk. They do not remove it: malware running on your computer can defeat them. Read [SECURITY.md](SECURITY.md) for the security model, the remaining risks and how to report a vulnerability.

## Privacy

The project collects no data and has no analytics. To work, the app does contact third parties: RPC endpoints receive your wallet addresses and signed transactions, and price services receive the token contracts your wallets hold. All of them can see your IP address. [PRIVACY.md](PRIVACY.md) lists every service and what it receives.

## Known limitations

- **Private keys and English seed phrases only.** Hardware wallets, phrases with an additional password (the "25th word") and other derivation paths are not supported.
- **No fee bump or replacement.** A transaction that stays unconfirmed is kept as Pending and tracked in the background.
- **One batch at a time,** on one network. Within a batch, several wallets run in parallel. An interrupted batch continues only while its own network is selected.
- **No bridge and no swap.** Assets stay on their network.
- **Fee-on-transfer tokens:** the destination receives less than was sent. The app reports the received amount after the transfer, not in the preview.
- **Only the tokens you enter are read.** The app does not tell you about other tokens in your wallets.
- **A batch with very many wallets takes hours,** see [Speed](#speed).
- **Long previews are checked in part.** With more than 500 eligible wallets, 500 of them are simulated one by one. Every wallet is still checked again right before its own transfer.
- **USD prices** are for reference. Tokens without a price show "—" and are not included in totals.
- **The app to install is for Windows only** at the moment, see [System requirements](#system-requirements).

## Troubleshooting

| What you see | What to do |
| --- | --- |
| START.bat says Node.js is missing | Follow the instructions on the screen, **close the window**, then run it again |
| START.bat says the app is running but does not respond | Run `STOP.bat`, then `START.bat` |
| Installing the libraries fails | Check the Internet connection, run `STOP.bat`, then `START.bat` again |
| A batch shows "Interrupted" | Unlock or import the wallets again, open the batch and click **Resume** |
| Every RPC reports an error | Settings → Network and RPC → Check again, or add your own RPC |
| "The network gas price … is above your limit" | Wait for gas to drop, or raise the limit in Gas Manager |
| The page on port 3200 belongs to another project | Another program used this address before. Close it, then reload the page with Ctrl+F5 |

The log is in `logs/app.log` (previous run: `logs/app.previous.log`). Private keys are filtered out of it, but it can contain wallet addresses. Check it before you share it.

**Backup:** close the app and copy the `data` folder. This does not replace your own copy of the private keys. A forgotten vault password cannot be recovered.

## Development

```powershell
npm ci                 # install the pinned versions
npm run check          # type check, lint, all tests, build
npm run test:fork      # full flow with real token contracts on a local fork of every main network
npm run test:web       # tests of the core again, with the database and cryptography of the web version
npm run test:web:chrome # the web version in a real Chrome, on a simulated chain
npm run build:site     # the website and the web version, in dist/site
npm run preview:web    # opens that web version on this computer
npm run test:live      # only READS data from every built-in network
npm run dev:server     # backend with automatic reload
npm run dev:web        # frontend with automatic reload
```

No test sends a transaction to a public network or needs a real private key.

```text
server/        Backend: API, keys, RPC, token scan, transaction engine
  core/walletBook.ts  Wallet list and balances, in memory and in the database
  core/portfolio.ts   Token list and balance scans
  core/engine.ts    Fund gas → transfer → sweep, recovery after a crash
  core/planner.ts   Preview and checks before a transfer
  core/networks.ts  Built-in networks: RPCs, limits, price sources
  core/fees.ts      How networks charge fees besides gas
  core/gas.ts       Gas formulas, BigInt only
  core/vault.ts     Holds and encrypts private keys
  core/rpc.ts       Several RPCs, failover, rate limits
web/           Frontend
browser/       Web version: runs the backend in a Web Worker, with replacements for Node.js modules
site/          Pages of the website
shared/        Shared types, Vietnamese translation of server messages
test/          Unit tests, integration tests, test contracts
scripts/       Start, stop, demo, checks against real data
docs/          User guides (Vietnamese versions in docs/vi)
data/          Your data, created when the app runs, ignored by Git
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the conventions. **Never post a private key, seed phrase or password anywhere.**

## License and disclaimer

Released under the [MIT License](LICENSE). Third-party components and data sources are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Use of this software is subject to the risks described in [DISCLAIMER.md](DISCLAIMER.md). Nothing in this repository is financial, investment, legal or tax advice.

Ethereum, BNB Smart Chain, Base, Binance, PancakeSwap, the names of other networks and all other names belong to their owners. This project is independent and is not affiliated with or endorsed by them.
