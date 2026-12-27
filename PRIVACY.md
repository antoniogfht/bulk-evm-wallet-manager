# Privacy

This document describes what EVM Bulk Wallet Manager stores on your computer and what it sends to other services. It describes the version of the source code it is published with.

## Summary

- The project has no server, no user accounts, no analytics, no advertising and no telemetry. The maintainers receive no data from your copy of the app.
- The app is not anonymous and not offline. To read balances and send transactions it has to contact third-party services, and these services receive **wallet addresses**, **signed transactions** and your **IP address**.
- Blockchain data is public. Anyone can see the addresses, balances and transactions of your wallets on a block explorer, and transfers between your wallets link them to each other.

## What is stored on your computer

| Place | Content | Encrypted |
| --- | --- | --- |
| RAM of the Node.js process | Private keys while the wallets are unlocked, your own RPC URLs | No |
| `data/app.db` | Wallet addresses, labels, balances, tokens, prices, settings, batches, transaction history. Signed transactions until their result is known | No |
| `data/app.db`, vault tables (only if you create a vault) | Private keys, your own RPC URLs | Yes, AES-256-GCM with a key derived from your password |
| `data/runtime.json` | Port, process ID and a token used by `STOP.bat`, while the app is running | No |
| `logs/app.log`, `logs/app.previous.log` | Events and errors. Private keys, long hexadecimal strings and URL paths are filtered out. Wallet addresses can appear | No |
| `.env` (only if you create it) | Settings and RPC URLs you write there | No |
| Files you export | Addresses, labels, balances or transactions, as CSV or Excel. No private keys | No |
| Browser tab | The selected language, in `sessionStorage` | No |

The app sets no cookies. Delete the `data` and `logs` folders to remove this data. Windows may keep other traces that the app does not control, such as the page file, the clipboard history or file backups.

### In the web version

The same data as in `data/app.db` is in the private file storage of your browser, including the vault if you create one. The selected language is in `sessionStorage`. If you allow networks of your own, that choice is in `localStorage`. There are no log files. Clearing the browser data for this website deletes everything.

Cloudflare delivers the files of the web version. It sees your IP address and which files you load, but no wallet address, balance, key or transaction. The web version contacts the RPC services of the main networks and the price services listed below. If you allow networks of your own, it also contacts the RPCs you enter.

## What is sent to other services

In the Windows app, every request goes out from the local Node.js process over HTTPS, and the browser page itself may connect only to the local app. In the web version, the requests go out from the page's worker.

### Needed for the app to work

| Service | Hosts | What it receives |
| --- | --- | --- |
| RPC of the selected network | See the next table | Wallet addresses, token contract addresses, signed transactions |
| Your own RPC, or the RPC of a network you add | The URLs you enter | The same, plus any API key contained in the URL |

Only the RPCs of the network selected on the Dashboard are contacted, and those of a network that still has a transaction without a result.

| Network | RPC hosts |
| --- | --- |
| BNB Smart Chain | `bsc-dataseed.bnbchain.org`, `bsc-dataseed1.defibit.io`, `bsc-dataseed1.ninicoin.io`, `bsc-rpc.publicnode.com` |
| Ethereum | `ethereum-rpc.publicnode.com`, `eth.drpc.org`, `gateway.tenderly.co` |
| Base | `mainnet.base.org`, `base-rpc.publicnode.com`, `base.drpc.org` |
| Arbitrum One | `arb1.arbitrum.io`, `arbitrum-one-rpc.publicnode.com`, `arbitrum.drpc.org` |
| OP Mainnet | `mainnet.optimism.io`, `optimism-rpc.publicnode.com`, `optimism.drpc.org` |
| Polygon | `polygon.drpc.org`, `polygon.publicnode.com`, `gateway.tenderly.co` |
| Avalanche | `api.avax.network`, `avalanche-c-chain-rpc.publicnode.com`, `avalanche.drpc.org` |
| opBNB | `opbnb-mainnet-rpc.bnbchain.org`, `opbnb-rpc.publicnode.com` |
| Linea | `rpc.linea.build`, `linea-rpc.publicnode.com`, `linea.drpc.org` |
| Scroll | `rpc.scroll.io`, `scroll-rpc.publicnode.com`, `scroll.drpc.org` |
| Gnosis | `rpc.gnosischain.com`, `gnosis-rpc.publicnode.com`, `gnosis.drpc.org` |
| Celo | `forno.celo.org`, `celo-rpc.publicnode.com`, `celo.drpc.org` |
| Sonic | `rpc.soniclabs.com`, `sonic-rpc.publicnode.com`, `sonic.drpc.org` |
| BNB Smart Chain Testnet | `bsc-testnet-dataseed.bnbchain.org`, `bsc-testnet.drpc.org` |
| Ethereum Sepolia | `ethereum-sepolia-rpc.publicnode.com`, `sepolia.drpc.org` |

### Prices

These services are not used on test networks and on networks you add yourself. There is no switch for them.

| Service | Host | What it receives |
| --- | --- | --- |
| DefiLlama | `coins.llama.fi` | Contract addresses of tokens your wallets hold |
| DexScreener | `api.dexscreener.com` | Contract addresses of tokens your wallets hold |

No service is asked which tokens a wallet holds.

### Only when you take an action

| Action | Service | What it receives |
| --- | --- | --- |
| You click a block explorer link | The explorer shown on the Dashboard for the network, such as `bscscan.com` or `etherscan.io` | The address or transaction you open |
| You click **Add network** and check an RPC | That RPC | A few requests about the network. No wallet address until you add the network |
| First start, or after an update | npm registry (`registry.npmjs.org`) | The names and versions of the packages to install |

Each service can see your IP address and the time of the requests. A service that receives many addresses from one IP address can conclude that they belong to the same person. Each service has its own privacy policy, and the project does not control how they use the data.

## What is not sent

The code does not send private keys, the vault password, seed phrases, wallet labels or exported files to any service. This statement can be checked in the source code and is covered by automated tests that inspect outgoing requests. It cannot cover malware or browser extensions on your computer.

## Reducing what you share

- Use your own RPC node or a provider you trust, and turn off *Fall back to public RPCs when your own RPCs fail*.
- Use a VPN if you do not want these services to see your IP address. The VPN provider then sees your connections instead.

## Changes

When the data flow changes, this is recorded in [CHANGELOG.md](CHANGELOG.md).
