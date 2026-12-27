# Networks, RPC setup and tokens

Vietnamese version: [docs/vi/rpc-and-tokens.md](vi/rpc-and-tokens.md).

## Choosing a network

Click a network in the **Network** panel on the **Dashboard**. Everything else in the app then shows this network: balances, tokens, the Master Gas Wallet balance, gas settings and new batches. The network cannot be changed while a batch is running.

Your wallets are the same on every network. When you open a network for the first time, the app reads the balances of all wallets there.

### Adding a network

1. Click **Add network** on the Dashboard.
2. Search for the network by name, coin or chain ID, or paste an **RPC URL** and click **Check**. The app reads the chain ID and the gas price, and finds out how fees are charged.
3. Compare the name, the coin symbol and the block explorer with the official website of the network, then click **Add and use this network**.

In the web version, you first allow networks of your own, and the page reloads. It may contact any https address from then on, instead of a fixed list of servers. You can turn this off in Settings.

| Message | Meaning |
| --- | --- |
| This RPC serves …, which is already in the list | Choose that network on the Dashboard. To use this RPC for it, enter it in Settings |
| Chain ID … is not in the list of public networks | A private or very new network, or an RPC that is not what it claims to be. Go on only if you know it |
| This network calculates its fees in a way the app cannot predict | The network is not supported, for example Mantle and ZKsync Era |
| Could not connect to this RPC | The RPC is down, the URL is wrong, or it does not accept requests from web pages (web version) |

Try one wallet with a small amount first. Fees were compared with real transactions on the built-in networks and on about 20 others, not on every network in the list.

**Remove this network** on the Dashboard deletes only the entry in the app. Your assets and the history stay. A network with an unfinished batch cannot be removed.

### Test networks

**BNB Smart Chain Testnet** and **Ethereum Sepolia** are built into the Windows app. Get free test coins from an official faucet.

## RPC

An RPC is the gateway for reading from and sending to a network. The app comes with 2 to 4 public RPCs for every built-in network, and switches to another one when one fails. Reading 30,000 wallets took 6 to 16 seconds with them, so for scans you usually do not need to set up anything.

Add your own RPC for large batches, or when you often hit rate limits:

1. Sign up with a provider that supports the network and get an `https://…` URL.
2. Select the network on the Dashboard, go to **Settings → Network and RPC** and enter one URL per line, 10 at most.
3. Save. The app checks the chain ID and refuses RPCs of other networks.

In the web version, the field appears after you allow networks and RPCs of your own. Your own RPCs are used first. URLs are not shown again after saving because they often contain an API key. Without an encrypted vault, your own RPCs are gone when the app closes.

| Setting | Default | Note |
| --- | --- | --- |
| Limit per RPC | 15 requests/second | Lower it if you hit rate limits, raise it if your paid plan allows more |
| RPC timeout | 12,000 milliseconds | |
| Fall back to public RPCs when your own RPCs fail | On | Turn it off to show your wallet addresses to one provider only |
| Parallel wallets | 3 | Raise it up to 20 for large batches. Lower it if the RPCs report rate limits |
| Confirmation blocks | 2 to 5, depending on the network | Raise it when you move large amounts |

## Tokens

A scan reads the coin of the selected network and the tokens on your list, nothing else. If the list is empty, only the coin is read.

### Built-in tokens

These tokens are on the list from the start. The contracts are in `server/core/defaultTokens.ts`.

| Network | Tokens |
| --- | --- |
| Ethereum | USDT, USDC, DAI, USDS |
| BNB Smart Chain | USDT, USDC, FDUSD, DAI, USD1 |
| Base | USDC, LUSDT and USDC.e of Lucid |
| Arbitrum One | USDC, USD₮0 |
| OP Mainnet | USDC, USD₮0, LUSDT and USDC.e of Lucid |
| Polygon | USDC, USDT0, LUSDT and USDC.e of Lucid |
| Avalanche | USDt, USDC |
| opBNB | USDT, FDUSD |
| Linea | USDC, LUSDT and USDC.e of Lucid |
| Scroll | USDC |
| Gnosis | USDC.e, EURe |
| Celo | USDC, USD₮ |
| Sonic | USDC, USDT |

You can hide or remove them. A removed token does not come back after a restart. Test networks and networks you add yourself have no built-in tokens.

### Adding tokens

1. Open **Token portfolio → Add tokens**.
2. Paste the contract addresses, one per line, 200 per network at most. Take them from the official website of the token or from a block explorer: many fake tokens use the same name.
3. Click **Add tokens**. Name, symbol and decimals are read from the network. Lines that are not a token are reported and stay in the box.

The balances of all wallets are then read once for the new tokens. Every network has its own list, because the same token has a different contract on each network.

Each token is one more read per wallet, so a short list is faster.

### Hiding and removing

- **Hide:** the token stays on the list but is no longer read. When you show it again, all wallets are read again.
- **Remove:** deletes the token and its saved balances from the app. Your assets do not change.

### Reading balances again

- **Scan balances** reads everything again. It also runs by itself after an import and after you add tokens.
- **Stop** ends a scan. What was read so far is kept, and the app shows how many wallets are still missing.
- If a read fails, the old balance stays and the wallet is marked. It is never replaced with 0.
- **Automatic refresh:** Settings → Automatic balance refresh. Off by default.

To look at one wallet, choose **By wallet** and paste its address into the search box.

### Special tokens

On Polygon and Celo, the coin of the network also has a token contract. The app does not accept it as a token, because moving it would also move the coins needed for the fee. Transfer the coin itself instead.

Tokens whose name contains a link or a reward offer are marked with a warning. Do not open the link.
