# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [1.3.0] - 2026-12-28

### Added

- A web version at <https://bulk-evm-wallet-manager.pages.dev/app/>. The same interface and core run inside the browser, on the 13 main networks. Networks and RPCs of your own need your permission first.
- A website in English and Vietnamese.

## [1.2.0] - 2026-12-28

### Added

- 36 built-in tokens on 13 networks, mostly stablecoins (USDT, USDC, DAI and others). Every scan reads them together with the coin. They can be hidden or removed like any other token, and stay removed after a restart.
- The Master Gas Wallet can be set from a seed phrase. Only one wallet of it is taken, by its account number, and its address is shown first.

## [1.1.0] - 2026-12-28

### Added

- **Import seed phrase** in the import window: one phrase of 12 to 24 English words per line, and the number of wallets to take from each one (path `m/44'/60'/0'/0/n`, as in MetaMask). A CSV may have label and address columns. The phrase itself is never saved.

### Fixed

- After an update, the browser could keep showing the old interface from its cache.

## [1.0.0] - 2026-12-25

First version of **EVM Bulk Wallet Manager**. It started from version 2.0.1 of EVM Multi-Wallet Manager and keeps its functions for networks, transfers, gas funding, sweep, recovery and the vault.

### Changed

- A scan reads only the coin of the selected network and the token contracts you enter. Default tokens, token lists, token discovery services and their API keys are gone.
- An import takes up to 100,000 keys and 16 MB. The keys are derived on several processor cores.
- Balances are read with up to 1,000 calls per request, spread over all RPCs of the network. A scan can be stopped, and what was read is kept.
- Several token contracts can be added at once.
- Wallets, holdings and the wallets of a batch are searched, sorted and paged by the server, so the page stays quick with long lists.
- A preview shows its progress and can be stopped. With more than 500 eligible wallets, 500 of them are simulated.
- The app uses port 3200 and the demo 3300, so it can run next to EVM Multi-Wallet Manager.

- A batch needs about half as many requests. Wallets share the answers about the newest block and the gas price, a receipt is asked for only when there is a new block, and receipts and simulations are spread over all RPCs. Nonces, balances and broadcasts still go to the preferred RPC first.

### Removed

- The web version and the project website.
