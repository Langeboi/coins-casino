# Deposits and withdrawals: how the money moves

This is the reference for every Coin that enters or leaves the site: the states a payment goes through, what makes double crediting or double refunding impossible, and how to check that the books add up.

## 1. Deposit lifecycle

Every payment to a player's permanent address is one row in `deposits` (`kind = 'address'`), keyed by the payment itself (`provider_id`: `BTC:<txid>:<output>`, `USDT-ERC20:<txhash>:<logIndex>`, or the NOWPayments payment id). Reading the chain again, or a provider sending the same webhook ten times, always lands on the same row.

```
                 seen on chain / provider webhook
   (nothing) ──────────────────────────────────► confirming ──┐ one timeline row per new
                                                     │  ▲     │ confirmation count
                     not seen again for 72 h         │  │ shows up again
                 ┌───────────────────────────────────┘  │
                 ▼                                      │
              dropped ──────────────────────────────────┘
                                                     │
                       enough confirmations          │
              ┌──────────────────────────────────────┤
              │ break / self-exclusion /             │ everything OK
              │ over a deposit limit / dust          ▼
              ▼                                   credited   (final)
            held ── admin: Credit ──────────────► credited
              └──── admin: Returned (refund tx) ─► returned  (final)
```

| Status | Meaning | Balance |
|---|---|---|
| `confirming` | Seen in the mempool or a block, not enough confirmations yet (BTC 2, LTC 6, DOGE 6, ETH/ERC-20 12) | unchanged |
| `dropped` | Never confirmed and not seen for `DEPOSIT_DROP_AFTER_HOURS` (72): fee-replaced, double-spent or reorged out. Goes back to `confirming` if it reappears | unchanged |
| `held` | Final on chain but not credited automatically: the player was on a break or self-excluded, it went over a deposit limit, or it was under `DEPOSIT_ADDRESS_MIN`. Waits on the Admin page | unchanged |
| `credited` | Coins added, at the USD price when it confirmed (never a price older than 10 minutes) | `+coins_credited` |
| `returned` | An admin sent the crypto back and recorded the refund transaction | unchanged |

The old fixed-amount invoice flow (`kind = 'invoice'`, NOWPayments only) adds `waiting`, `partially_paid`, `failed` and `expired` before `credited`.

Ethereum payments are checked against their transaction receipt right before crediting: a reverted transaction, or one a reorg removed, is never credited.

## 2. Withdrawal lifecycle

```
 player requests ──► pending_review ──► processing ──► sent            (provider payouts)
   (Coins and fee       │    │              └────────► review ──► sent | rejected
    leave the           │    └─ admin: Mark paid (tx hash) ──► sent   (manual payouts)
    balance now)        ├─ admin: Reject (reason) ──► rejected  (refunded)
                        └─ player: Cancel ─────────► cancelled (refunded)
```

`sent`, `rejected`, `failed` and `cancelled` are final. A payout whose result is unknown (timeout, provider error after it accepted the request) goes to `review`, never to an automatic refund: an admin checks the provider and decides.

## 3. What makes double spending impossible

Each rule below holds on its own, so a bug in one place is caught by the next.

1. **One writer at a time.** Every balance change runs in a transaction; on SQLite that's `BEGIN IMMEDIATE`, on Postgres every write transaction takes the same cluster-wide advisory lock first, so two servers can't interleave.
2. **Balances can't go negative.** `ledger.post()` updates the balance with one conditional statement (`balance + x >= 0`), and `users.balance` has a `CHECK (balance >= 0)`.
3. **State checks happen inside the transaction.** Crediting a deposit, refunding a withdrawal and marking it paid each re-read the status inside the transaction and update with `WHERE status = <the status just read>`. (Before launch a player's Cancel could refund a withdrawal an admin had just started paying out; that's what this closed.)
4. **The database allows one ledger row per payment.** Partial unique indexes on `transactions.ref`: one `deposit` row per `deposit:<id>`, one `withdrawal`, `withdrawal_fee` and `withdrawal_refund` per `withdrawal:<id>`, one row per tip side, one jackpot share per player per round. Even if the credit code ran twice, the second insert is refused and the whole transaction rolls back.
5. **Finished payments are frozen.** Triggers refuse any change of status, amount or owner on a `credited`/`returned` deposit or a `sent`/`rejected`/`failed`/`cancelled` withdrawal.
6. **The ledger, the audit log and the payment timeline are append-only.** Triggers refuse `UPDATE` and `DELETE`.
7. **Withdrawals can't go to a casino deposit address**, and an admin can't approve their own withdrawal.

## 4. The timeline (`payment_events`)

Every step above writes one row, in the same transaction as the change: `from_status → to_status`, confirmations, crypto amount, Coins, the source (`chain`, `webhook`, `player`, `admin`, `system`), the admin who did it, and a note (transaction hash, hold reason, rejection reason). Open it from **Admin → Recent deposits → Timeline** or any withdrawal card's **Timeline** link; it also shows the ledger rows the payment produced. API: `GET /api/admin/payments/deposit/<id>` and `/withdrawal/<id>`.

Payments made before this table existed simply show no timeline.

## 5. Reconciliation

`src/reconcile.js` checks, at every start and on the Admin page's Integrity card:

- every credited deposit has exactly one `deposit` ledger row for exactly `coins_credited`, for the same player;
- every `deposit` ledger row belongs to a credited deposit (no Coins without a deposit behind them);
- every withdrawal's `withdrawal` + `withdrawal_fee` rows add up to `-coins`;
- refunded withdrawals (`failed`, `rejected`, `cancelled`) have exactly one refund of `+coins`, and no other withdrawal has one.

Together with the balance-equals-ledger check, a clean Integrity card means: every Coin on the site came from a credited deposit, a bet or a recorded admin adjustment, and no withdrawal was both paid and refunded. If it shows a problem, stop withdrawals and look at the listed payment's timeline before anything else.

## 6. Daily routine

- Admin → Payments: work through **Withdrawal requests** and **Held deposits**.
- Check the Integrity card is green.
- Check each chain on **Deposit wallets** shows `OK` and that its first address still matches your own wallet (after every deploy).
- Sweep deposit addresses to cold storage from your own wallet software; the server never holds a private key.
