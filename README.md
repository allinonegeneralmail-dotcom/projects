# Pharma ERP

Inventory, billing and accounts for a pharma distributor, built to be used
from a phone, a tablet or a desktop browser. One small server holds the data;
every device on your network opens the same app in its browser.

This is an original application. It is not affiliated with, derived from, or
compatible with any commercial ERP product.

## What it does

**Stock**
- Items with batch number, expiry, MRP, purchase rate and sale rate
- Low-stock warnings from a reorder level you set per item
- Expired and expiring-in-90-days report
- Schemes such as "10 + 1 free", filled in automatically on a sale

**Buying and selling**
- Purchases: supplier bills bring stock in, including free quantity
- Sales: GST invoices that offer the earliest-expiring batch first, with free
  quantity and line discount; CGST + SGST or IGST is chosen from the
  customer's state; invoices can be printed
- Sales orders: a salesman takes an order on a phone; the office turns it into
  an invoice in one tap, with batches picked automatically
- Returns: made against the original invoice or purchase bill, at that bill's
  price and GST rate
- Cancelling a sale or purchase (admins), which puts the stock back

**Accounts**
- Customer and supplier ledgers with opening balance, running balance and
  credit limit
- Receipts and payments (cash, UPI, bank, cheque), expenses
- Cash book, bank book, day book, profit and loss
- Reports for a date range: sales, purchases, GST by rate, HSN summary,
  estimated gross profit, and CSV downloads for your accountant

**Running the business**
- Users with their own sign-in: staff (billing, stock, payments) and admin
  (also users, cancellations, corrections, business details)
- Import items, customers, suppliers and opening stock from spreadsheets
  (CSV), and export them
- A backup of the data every day, the newest 14 kept
- Works on phone, tablet and desktop; light and dark mode; "Add to Home
  screen" on phones

**Checks it makes for you**
- You can't sell more than a batch holds, and expired batches can't be billed
- You can't return more than was billed, or cancel a bill that has returns
- A later purchase can't quietly change a batch's expiry or MRP
- The same supplier bill can't be entered twice, and a save retried after a
  dropped connection isn't recorded twice

## Run it

Needs [Node.js](https://nodejs.org) 22.13 or newer. No other installs.

```bash
npm start
```

Open <http://localhost:3000> on that computer and create the first (admin)
account. On a phone or tablet on the same Wi-Fi, open
`http://<computer's IP>:3000`.

On a Windows PC you do not need to type any of this. Follow the next section.

First-time setup is open only on the computer running the app. To set up
from another device you need the 6-digit setup code the app prints when it
starts (on Windows it is in `pharma-erp.log`).

Settings (environment variables):

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Use `127.0.0.1` to keep the app to this computer |
| `DB_FILE` | `data.db` in the app folder | Where the data is kept |
| `BACKUP_DIR` | `backups` beside the data file | Where daily backups go |
| `BUSINESS_TZ` | `Asia/Kolkata` | Time zone used for "today" and expiry |
| `ALLOWED_HOSTS` | none | Extra names the app may be opened under, comma separated (IP addresses, `localhost` and the computer's own name always work) |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, so sign-in limits see each visitor's own address |

All data lives in `data.db` (plus `data.db-wal` and `data.db-shm` while the
app is running). **Do not back up by copying `data.db` alone**: recent entries
may still be in the `-wal` file. Copy the files in the `backups` folder, which
are complete on their own, or stop the app and copy the whole folder.

## Windows: step by step for the shop PC

This part is for the person who runs the shop. You do not need to know
anything about computers. Every file you double-click is in the `windows`
folder inside the app folder. These steps are for Windows 10 and Windows 11.

### Set it up (you do this once)

1. **Install Node.js.** Pharma ERP needs this free program, version 22.13 or
   newer. The version on the page below is new enough.
   - Open <https://nodejs.org/en/download> in your browser.
   - Download the **Windows Installer** (the file ending in `.msi`).
   - Open the downloaded file. Click **Next** on every screen, then
     **Finish**.
2. **Put the app on the PC.** Copy the whole app folder (the one that holds
   `server.js` and the `windows` folder) onto the PC's own disk. A good place
   is `C:\PharmaERP`.
   - From GitHub: click the green **Code** button, then **Download ZIP**.
   - If you were given a ZIP file, right-click it and choose **Extract All**
     first. The app does not work from inside a ZIP file.
   - Do not keep the folder in OneDrive, Google Drive or Dropbox. Do not keep
     it on a network drive. Those can damage the data file while the app is
     running.
3. **Start the app.** Open the `windows` folder. Double-click
   **Start Pharma ERP**. A black window opens. A few seconds later your
   browser opens the app.
   - If Windows says "Windows protected your PC", click **More info**, then
     **Run anyway**.
   - If Windows shows a "Windows Security Alert" about Node.js, tick
     **Private networks** and click **Allow access**.
4. **Create your sign-in.** The first time, the app asks you to create your
   sign-in. Do this on the PC. Write the password down and keep it safe.
5. **Leave the black window open.** That window is the app. You can minimise
   it. If you close it, the app stops.
6. **Allow phones and tablets.** Double-click **Allow phones and tablets**.
   Read what it says, then press any key. Windows asks "Do you want to allow
   this app to make changes to your device?" Choose **Yes**.
7. **Open the app on a phone.**
   - Connect the phone to the same Wi-Fi as the PC.
   - Look at the black window on the PC. Under "On a phone or tablet" it shows
     an address like `http://192.168.1.5:3000`. Yours will have different
     numbers.
   - Open the browser on the phone (Chrome or Safari). Type that address
     exactly, with `http://` at the start and `:3000` at the end.
   - Sign in. To get an app icon, open the browser menu and choose
     **Add to Home screen**.
8. **Optional: start the app automatically.** Double-click
   **Install autostart**. From then on the app starts by itself when you sign
   in to Windows.

### Every day

- **To start:** double-click **Start Pharma ERP**. With autostart, it is
  already running when you sign in to Windows. It sits minimised on the
  taskbar, named "Pharma ERP".
- **To open the app on the PC:** double-click **Start Pharma ERP**. If the app
  is already running, this just opens it in your browser. You can also type
  `http://localhost:3000` in the browser.
- **To stop:** close the black window.
- Staff can use the app only while the PC is on and the black window is open.

### What each file in the `windows` folder does

| File | What it does | Does Windows ask "allow changes"? |
| --- | --- | --- |
| **Start Pharma ERP** | Starts the app. Shows the addresses to open. Opens your browser. If the app is already running, it only opens the browser. | No |
| **Install autostart** | Makes the app start by itself when you sign in to Windows. It puts one shortcut in your Startup folder. | No |
| **Remove autostart** | Undoes that. The app no longer starts by itself. | No |
| **Allow phones and tablets** | Adds one Windows Firewall rule. It lets devices on your own (Private) network reach the app on port 3000. | Yes. Choose **Yes**. |
| **Remove phone access** | Removes that rule. Phones and tablets can no longer reach the app. | Yes. Choose **Yes**. |
| **Restore backup** | Brings back an older copy of your data. It keeps your present data in a safe folder first. | No |

None of these files downloads anything. None of them deletes your data. Keep
them together in the `windows` folder.

### How to find the PC's address

Phones need the PC's address. There are three ways to find it.

- **Easiest:** look at the black window. The address is under
  "On a phone or tablet on the same Wi-Fi".
- **In Windows 11:** open **Settings**, then **Network & internet**, then
  **Wi-Fi**, then the name of your Wi-Fi. Find the line **IPv4 address**.
- **In Windows 10:** open **Settings**, then **Network & Internet**, then
  **Wi-Fi**. Click the name of your Wi-Fi. Find the line **IPv4 address**.

The address looks like `192.168.1.5`. On the phone you type
`http://192.168.1.5:3000`, using your own numbers.

The address can change after the router or the PC is restarted. If the phones
stop connecting, check the address again. The black window shows the address
it found when the app started.

### Backups

- The app makes a backup of all your data once a day. You do not have to do
  anything.
- The backups are in the `backups` folder inside the app folder.
- Each backup is one file, named by date: `data-2026-01-31.db` is the backup
  of 31 January 2026. The date is written year-month-day.
- A backup holds your data as it was when the backup was made. That is
  usually when the app was first started on that day.
- The app keeps the newest 14 backups. It deletes older ones by itself.

These backups are on the same PC as the app. If the PC breaks or is stolen,
they are lost too. So copy them to a USB drive regularly.

**Copy the backups to a USB drive (once a week, or more often):**

1. Plug in the USB drive.
2. Open the app folder, for example `C:\PharmaERP`.
3. Right-click the `backups` folder and choose **Copy**.
4. Open the USB drive in File Explorer. Right-click an empty space and choose
   **Paste**. If Windows asks about replacing files, choose to replace them.
5. Remove the USB drive. Keep it away from the PC, for example at home.

You can do this while the app is running.

Do not use a copy of `data.db` alone as your backup. While the app is in use,
your newest entries may be in a second file beside it, `data.db-wal`. A copy
of `data.db` alone can miss them. Copy the `backups` folder instead.

**Bring back a backup:**

1. Close the black window. The app must be stopped.
2. Double-click **Restore backup**.
3. It lists the backups, newest first. Type the number of the one you want.
   Press Enter.
4. Type `YES` and press Enter.
5. Double-click **Start Pharma ERP** and check your data.

Your present data is not deleted. **Restore backup** moves it into a new
folder inside `backups`. The folder name starts with `before-restore`. The
window tells you the exact name.

To use a backup from a USB drive, first copy the file from the USB drive into
the `backups` folder. Then follow the steps above.

**Undo a restore.** This needs care. If you are not sure, ask for help first.

1. Close the black window.
2. In the app folder, make a new folder named `set-aside`. Move `data.db`
   into it. If you see `data.db-wal` and `data.db-shm`, move them into it too.
   None of these three files may stay in the app folder.
3. Open the `before-restore` folder inside `backups`. Copy every file in it
   into the app folder.
4. Double-click **Start Pharma ERP** and check your data.

### Move the app to a new PC

1. On the old PC, close the black window.
2. Copy the **whole** app folder to a USB drive. Copy the folder itself, not
   single files. Your data is in several files in that folder (`data.db`,
   sometimes `data.db-wal` and `data.db-shm`, and the `backups` folder). They
   must stay together.
3. On the new PC, install Node.js (step 1 of the setup above).
4. Copy the folder from the USB drive to the new PC, for example to
   `C:\PharmaERP`.
5. Double-click **Start Pharma ERP**. Check that your data is there.
6. Double-click **Allow phones and tablets**. If you want autostart,
   double-click **Install autostart**.
7. The new PC has a new address. Give the new address to your staff.
8. On the old PC, double-click **Remove autostart** and
   **Remove phone access**. Do not use the app on the old PC any more. The two
   PCs do not share data.

If you only move the folder to another place on the same PC, run
**Install autostart** again afterwards.

### If something does not work

**A phone or tablet cannot open the app.** Check these in order.

1. Is the black window open on the PC? If not, double-click
   **Start Pharma ERP**.
2. Does the app open on the PC itself at `http://localhost:3000`? If not, fix
   that first.
3. Is the phone on the same Wi-Fi as the PC? Mobile data does not work. A
   "guest" Wi-Fi does not work.
4. Is the address typed exactly? It starts with `http://`, not `https://`. It
   ends with `:3000`.
5. Has the PC's address changed? See "How to find the PC's address" above.
6. Did you run **Allow phones and tablets**? Run it again. It does no harm.
7. Does Windows treat your Wi-Fi as "Public"? The firewall rule works only on
   "Private" networks. In Windows 11 open **Settings**, **Network & internet**,
   **Wi-Fi**, then the name of your Wi-Fi, and choose **Private network**. In
   Windows 10 open **Settings**, **Network & Internet**, **Wi-Fi**, click the
   name of your Wi-Fi, and choose **Private**. Do this only on your own Wi-Fi.
8. Did you click **Cancel** on a "Windows Security Alert" about Node.js? Then
   Windows blocks it. Open the Start menu and type
   `Allow an app through Windows Firewall`. Open it. Click **Change settings**.
   Find **Node.js JavaScript Runtime**. Tick the **Private** box on every such
   line. Click **OK**.
9. Has the PC gone to sleep? A sleeping PC cannot answer. Open **Settings**,
   then **System**, then **Power & battery** (Windows 11) or
   **Power & sleep** (Windows 10). Set sleep to **Never** when plugged in.
10. Still not working? Some Wi-Fi routers stop devices from talking to each
    other. Ask the person who set up your Wi-Fi about "client isolation".

**"Port already in use", or a message with `EADDRINUSE`.**

- The app is probably running already. Double-click **Start Pharma ERP**. If
  it says "already running", all is well. It opens the app in your browser.
- If it says another program is using port 3000, restart the PC and try
  again.
- If that does not help, ask a technical person to change the port. The line
  `set "PORT=3000"` is near the top of three files: **Start Pharma ERP**,
  **Allow phones and tablets** and **Restore backup**. The number must be the
  same in all three. Then run **Allow phones and tablets** again. Phones must
  use the new number at the end of the address.

**"'node' is not recognized", or a message that Node.js is missing or too
old.**

- Node.js is not installed, or it is an old version. Do step 1 of the setup
  again. It installs the newest version over the old one.
- Then restart the PC and double-click **Start Pharma ERP** again.

**The black window says the app has stopped.**

- Read the message in the window. Take a photo of it for the person who helps
  you.
- The same message is saved in the file `pharma-erp.log` in the app folder.
- Your data is not deleted when the app stops. Start the app again.

**Nothing happens, or the window says it cannot find the rest of the app.**

- The file was probably opened from inside a ZIP file. Extract the ZIP file
  first (step 2 of the setup above).
- Keep all the files together. Do not move a file out of the `windows` folder.

## Before using it for real business

- **It is new.** It has automated tests and has been exercised in a browser,
  but it has not been run by a real business yet. Run it beside your current
  system for a while and compare the numbers.
- **Have your accountant check the tax figures** against your own practice.
  Known gaps: no GSTR-1 or other return files, no e-invoice or e-way bill,
  and CGST and SGST are shown as the invoice's GST split in two (they can
  differ by one paisa when the total is odd).
- **The connection is plain HTTP.** On your own Wi-Fi that is usually
  acceptable. Do **not** expose it to the internet without HTTPS in front of
  it (a reverse proxy or a tunnel), with `ALLOWED_HOSTS` and `TRUST_PROXY` set.
- **Backups are on the same disk as the data.** Copy the `backups` folder to
  a USB drive or cloud folder regularly.
- **Not built yet:** editing a saved bill (cancel it and enter it again),
  carrying forward the short part of an order, opening cash or bank balance,
  barcode scanning, multiple branches, and price lists per customer.
- Sales, purchase and return lists show the latest 200 entries.

## Development

```bash
npm test
```

`store.js` holds the database and business rules, `server.js` the HTTP API and
login, `public/` the interface. Tests cover the store and the HTTP layer.

`windows/` holds the double-click scripts described above. They must stay
plain ASCII with CRLF line endings (`.gitattributes` stops git from changing
them). `test/windows-scripts.test.js` checks their format and the Node
one-liners inside them; it cannot run them, so try any change to a `.bat`
file on a real Windows PC.
