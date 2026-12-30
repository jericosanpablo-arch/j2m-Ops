# J2M Prints Ops

Order tracking, money and receipts for J2M Prints (framed-picture printing). One static web app, no build step.

## What it does
- **Home** – collected / expenses / net profit against a monthly goal, six-month chart of money in, money out and profit, orders due this week, open orders by stage, "needs attention" list, best sellers
- **Search** – press Cmd/Ctrl+K or `/` to find an order or customer, jump to a page, or start a new order, payment or expense
- **Orders** – customer, items (size × package × qty), deposit & balance, image checklist, status stepper, per-order costs and margin, reply templates, print-file folder path, preview images
- **Order board** – drag orders between stages, or use the move button on a phone
- **Customers** – repeat customers, amount paid, balance, one-click repeat order
- **Money** – payments and expenses with receipt photos, profit by month, CSV export
- **Receipts** – every payment proof and expense receipt in one grid
- **Assistant** – paste a customer message → pre-filled order; read a GCash/receipt screenshot; ask questions about the numbers
- **Settings** – price list, deposit %, lead time, reply templates, laptop folder root, backup/restore

## Run it
Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

## Deploy on GitHub Pages
1. Push this folder to a repo.
2. Settings → Pages → Source: **Deploy from a branch**, branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/`.

## Where data lives
| Host | Orders / money | Photos | Claude |
|---|---|---|---|
| GitHub Pages / local | this browser's localStorage | this browser's IndexedDB | Anthropic API key set in Settings |
| claude.ai artifact | shared artifact database | artifact asset store | signed-in viewer's claude.ai account, no key |

Use **Settings → Backup** to move data between browsers or devices (photos and the API key are not included in the backup file).

### Claude on GitHub Pages
Create a key at <https://console.anthropic.com>, paste it in **Settings → Claude (API key)**. It is stored only in the browser and sent only to `api.anthropic.com`. The default model is `claude-sonnet-5-6`; change it in the same card.

## Project layout
```
index.html        markup
css/style.css     styles (light theme; colours come from the logo: cyan = money in, magenta = money out or late, yellow = money owed, black = result)
img/logo.svg      J2M Prints logo (also drawn inline in index.html)
img/icon.svg      browser tab icon
js/platform.js    host adapter: claude.ai capabilities or localStorage/IndexedDB/Anthropic API
js/app.js         app logic
```

## Print files per customer
Each order gets a folder name like `~/Pictures/J2M Orders/2026/ORD-0012 Maria Santos`. Keep the full-resolution files there on the laptop; the app stores the path and small previews only.
