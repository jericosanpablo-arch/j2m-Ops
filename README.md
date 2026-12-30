# J2M Prints Ops

Order tracking, money and receipts for J2M Prints (framed-picture printing). One static web app, no build step.

## What it does
- **Overview** – collected / expenses / net profit, order pipeline funnel, insight card, "needs attention" list
- **Orders** – customer, items (size × package × qty), deposit & balance, image checklist, status stepper, per-order costs and margin, reply templates, print-file folder path, preview images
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
css/style.css     styles (light + dark)
js/platform.js    host adapter: claude.ai capabilities or localStorage/IndexedDB/Anthropic API
js/app.js         app logic
```

## Print files per customer
Each order gets a folder name like `~/Pictures/J2M Orders/2026/ORD-0012 Maria Santos`. Keep the full-resolution files there on the laptop; the app stores the path and small previews only.
