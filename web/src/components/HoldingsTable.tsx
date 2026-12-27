import type { ReactNode } from 'react';
import type { Asset, HoldingQuery, Portfolio } from '../../../shared/types.ts';
import { api } from '../lib/api.ts';
import { exactUnits, usd } from '../lib/format.ts';
import { useScanInterval } from '../lib/hooks.ts';
import { coin, tokenName, tr } from '../lib/i18n.ts';
import { AddressText, Loading, TableFrame, usePaged } from './ui.tsx';

/** What is needed to show an amount of the coin or a token. */
export interface AssetName {
  symbol: string;
  name: string;
  decimals: number;
}

export function assetName(portfolio: Portfolio, asset: Asset): AssetName {
  const token = portfolio.tokens.find((t) => t.address === asset);
  return token ?? { symbol: coin, name: tr('Native coin'), decimals: 18 };
}

/** Everything the wallets hold, wallet by wallet. */
export function HoldingsTable({ portfolio, query, oneWallet, empty }: { portfolio: Portfolio; query: Omit<HoldingQuery, 'limit' | 'offset'>; oneWallet?: boolean; empty: ReactNode }) {
  const { data, pager } = usePaged({
    list: ['portfolio', 'holdings', query],
    size: 100,
    load: (page) => api.holdings({ ...query, ...page }),
    interval: useScanInterval(),
  });
  if (!data) return <Loading />;
  if (data.total === 0) return empty;
  return (
    <>
      <TableFrame>
        <table className="data-table">
          <thead>
            <tr>
              {!oneWallet && <th>{tr('Wallet')}</th>}
              <th>Token</th>
              <th>Contract address</th>
              <th className="right">{tr('Balance')}</th>
              <th className="right">{tr('USD value')}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((h) => {
              const { symbol, name, decimals } = assetName(portfolio, h.asset);
              return (
                <tr key={`${h.wallet}${h.asset}`}>
                  {!oneWallet && (
                    <td>
                      <AddressText value={h.wallet} />
                      <span className="ml-1 text-faint">{h.label}</span>
                    </td>
                  )}
                  <td>
                    <strong>{symbol}</strong> <span className="text-faint">{tokenName(name)}</span>
                  </td>
                  <td>{h.asset === 'native' ? '—' : <AddressText value={h.asset} />}</td>
                  <td className="right">{exactUnits(h.balance, decimals)}</td>
                  <td className="right">{usd(h.usdMicros)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
      {pager}
    </>
  );
}
