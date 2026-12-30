# J2M Prints Ops

Order tracking, money and receipts for J2M Prints (framed-picture printing). One static web app, no build step.

## What it does
- **Home** – collected / expenses / net profit against a monthly goal, six-month chart of money in, money out and profit, orders due this week, open orders by stage, "needs attention" list, best sellers
- **Search** – press Cmd/Ctrl+K or `/` to find an order or customer, jump to a page, or start a new order, payment or expense
- **Orders** – customer, items (size × package × qty), deposit & balance, image checklist, status stepper, per-order costs and margin, reply templates, print-file folder path, preview images
- **Order board** – drag orders between stages, or use the move button on a phone
- **Stock** – paper, frames and glass counted per size; an order takes what it needs when it moves to Printing and gives it back if it moves back or is deleted; low and out-of-stock items show on Home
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

## How stock counting works
- A stock item (say "Frame 8x10") is tied to a size and to the packages that use it. **Start from my price list** on the Stock page makes paper, frame and glass items for every size.
- You type a count when you first set it up, when a delivery arrives (**Add stock**) or when you recount the shelf (**Count stock**).
- When an order moves to **Printing**, it records what it took: one of each matching item per piece. What is on hand is always the count minus what orders took, so two people working at once cannot overwrite each other's numbers.
- Moving an order back before Printing, or deleting it, gives its stock back. Cancelling after printing does not. Orders that were already printed before an item was counted take nothing.
- Renaming a size or package in Settings carries over to the stock items that use it and to orders not printed yet.

## Shared database and sign-in (optional)
By default everything stays in the browser it was typed into. To share one set of data between people, with a sign-in, connect a [Supabase](https://supabase.com) project:

1. Create a Supabase project.
2. **Authentication → Sign In / Providers**: turn off "Allow new users to sign up".
3. **Authentication → Users → Add user**: create each person (email + strong password, "Auto Confirm User" ticked).
4. **SQL Editor**: paste all of [`supabase/setup.sql`](supabase/setup.sql) and run it. The result lists the members; it should be exactly the people from step 3.
5. Copy the **Project URL** and the **publishable key** into [`js/config.js`](js/config.js).

How it is protected:
- Only the project URL and the publishable key are in this repo. They are meant to be public. **Never commit the secret or `service_role` key.**
- The database itself checks every request: only signed-in people on the member list (`app_members`) can read or change anything. An account created later is not a member until `setup.sql` is run again.
- Receipt photos and print previews are in a private storage bucket with the same rule.
- The Claude API key is never sent to the database; each browser keeps its own.
- If the database cannot be reached the app stays on the sign-in screen. It does not fall back to local data.

`setup.sql` is safe to run more than once. Run it again after updating the app if the app says a table is missing.

To add or remove a person later: add or delete the user under Authentication → Users, then run `setup.sql` again (deleting a user removes them from the member list automatically).

## Project layout
```
index.html        markup
css/style.css     styles (light theme; colours come from the logo: cyan = money in, magenta = money out, late or out of stock, yellow = money owed or stock running low, black = result)
img/logo.svg      J2M Prints logo (also drawn inline in index.html)
img/icon.svg      browser tab icon
js/config.js      database address and publishable key (empty = data stays in the browser)
js/platform.js    host adapter: claude.ai capabilities, Supabase, or localStorage/IndexedDB; Anthropic API
js/vendor/        supabase-js 2.121.0 (MIT), loaded only when a database is configured
supabase/setup.sql  tables, access rules and photo storage for the shared database
js/app.js         app logic
```

## Print files per customer
Each order gets a folder name like `~/Pictures/J2M Orders/2026/ORD-0012 Maria Santos`. Keep the full-resolution files there on the laptop; the app stores the path and small previews only.
