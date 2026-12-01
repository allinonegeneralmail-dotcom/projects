# Pharma ERP

Inventory, billing and accounts for a pharma distributor, built to be used
from a phone, a tablet or a desktop browser. One small server holds the data;
every device on your network opens the same app in its browser.

This is an original application. It is not affiliated with, derived from, or
compatible with any commercial ERP product.

## What it does

- **Items and stock** with batch number, expiry, MRP, purchase rate and sale rate
- **Purchases**: supplier bills bring stock in, including free quantity
- **Sales**: GST invoices that pick the earliest-expiring batch first, with
  free quantity and line discount; CGST + SGST or IGST is chosen from the
  customer's state; invoices can be printed
- **Safety checks**: you can't sell more than a batch holds, and expired
  batches can't be billed
- **Customers and suppliers** with opening balance, ledger and running balance
- **Receipts and payments** (cash, UPI, bank, cheque)
- **Reports**: dashboard, stock value, expired / expiring in 90 days,
  who owes you, whom you owe
- Password sign-in; light and dark mode; "Add to Home screen" on phones

## Run it

Needs [Node.js](https://nodejs.org) 22.13 or newer. No other installs.

```bash
npm start
```

Open <http://localhost:3000> on that computer and create your password.
On a phone or tablet on the same Wi-Fi, open `http://<computer's IP>:3000`.

Settings (environment variables): `PORT` (default 3000), `HOST` (default
`0.0.0.0`; use `127.0.0.1` to keep it to this computer), `DB_FILE` (default
`data.db` in the current folder).

All data lives in that one `data.db` file. **Back it up** by copying it while
the server is stopped.

## Before using it for real business

- The connection is plain HTTP. On your own Wi-Fi that is usually acceptable;
  do **not** expose it to the internet without HTTPS in front of it
  (a reverse proxy or a tunnel).
- There is one shared password and no per-user roles yet.
- Saved bills can't be edited or cancelled yet, and there are no sales
  returns or credit notes.
- No GST return exports (GSTR-1 etc.), e-invoice or e-way bill.
- Have your accountant check the tax figures against your own practice
  before relying on them.

## Development

```bash
npm test
```

`store.js` holds the database and business rules, `server.js` the HTTP API and
login, `public/` the interface. Tests cover the store and the HTTP layer.
