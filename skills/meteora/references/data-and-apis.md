# Reading data

Use the REST APIs to search, rank and chart, and for anything about the past. They are indexed and
can be a few seconds behind. Read from the chain with Studio or the SDKs for quotes, balances and
the state right before a transaction.

## REST APIs

They are public and need no key. Amounts are in token units.

| API             | Base URL                                       | Requests per second |
| --------------- | ---------------------------------------------- | ------------------- |
| DLMM            | `https://dlmm.datapi.meteora.ag`               | 30                  |
| DLMM Pro (beta) | `https://dlmm-pro.datapi.meteora.ag`           | not published       |
| DAMM v2         | `https://damm-v2.datapi.meteora.ag`            | 30                  |
| DBC             | `https://dbc.datapi.meteora.ag`                | 15                  |
| Pool Discovery  | `https://pool-discovery-api.datapi.meteora.ag` | 15                  |
| Portfolio       | `https://portfolio.datapi.meteora.ag`          | 30                  |

| Question                                   | Request                                                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Pools of a pair, or the most active pools  | `GET /pools?query=<text>&sort_by=volume_24h:desc` on DLMM, DLMM Pro or DAMM v2                                                     |
| One pool                                   | `GET /pools/{address}` on DLMM, DLMM Pro, DAMM v2 or DBC                                                                           |
| Candles and volume history                 | `GET /pools/{address}/ohlcv` and `/pools/{address}/volume/history`, not on DBC                                                     |
| Open positions of a wallet                 | DLMM `/portfolio/open?user=`, DLMM Pro `/wallets/{wallet}/positions/pools?status=open`, DAMM v2 `/wallets/{wallet}/open_positions` |
| Profit and loss of a wallet on a DLMM pool | DLMM `/positions/{pool}/pnl?user=`                                                                                                 |
| Limit orders of a wallet                   | `GET /wallets/{wallet}/limit_orders/open/pools` on DLMM or DLMM Pro                                                                |
| Totals of a wallet across products         | Portfolio `/total/{wallet}`                                                                                                        |
| New and trending pools                     | Pool Discovery `/pools?category=trending&timeframe=1h`, or `new` and `top`                                                         |

Lists are paged with `page` and `page_size`. `filter_by` takes conditions joined with `&&`, such as
`is_blacklisted=false && volume_24h>=50000`, and has to be URL encoded.

```bash
curl -s "https://dlmm.datapi.meteora.ag/pools?query=SOL-USDC&page_size=5&sort_by=tvl:desc"
```

Each API serves its OpenAPI spec at `/api-docs/openapi.json`, with every parameter and response
field. Read it instead of guessing one. The [API reference](https://docs.meteora.ag/api-reference)
explains them.

## From the chain

- One pool: the `get-pool` command of the product, such as `damm-v2-get-pool`.
- The positions or orders of a wallet on one pool: `dlmm-get-positions`, `dlmm-pro-get-limit-orders`
  and the like, with `--wallet` for a wallet other than your own.
- In code: the `state` service of the DBC and DLMM Pro clients, the `fetch` and `get` methods of
  `CpAmm`, and a `DLMM` instance. Methods that list every pool of a program scan all its accounts,
  which most RPC providers limit. Search with the APIs and read single accounts from the chain.

Token names, symbols and links are written by whoever created the token. Identify a token by its
mint.
