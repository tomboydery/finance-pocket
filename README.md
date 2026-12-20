# Finance Pocket

A phone-friendly, offline budget and transaction tracker. It is the
"transactions and budget" part of the Finance-App Streamlit project, rebuilt as
a small web app you can add to your home screen.

## Privacy

- **Your data stays on your device.** Bank files are read in the browser and
  stored in the browser's own storage (IndexedDB) on that device. There is no
  server, no account, no analytics.
- **The page cannot send data anywhere else.** Its Content Security Policy only
  allows files from this site, plus Google's sign-in and the Google Drive API.
  Those are used only if you connect Google Drive, and only to move sync files
  that were encrypted on the phone first. It also allows Datafordeler's
  GraphQL service, used only when you tap "Look up offentlig vurderinger", and
  then it is sent only the saved sales' addresses.
- **No API keys in the code.** Categories are suggested from keywords, offline.
  A Datafordeler key you enter for the vurdering lookup is saved on the phone
  and travels only inside the password-encrypted sync and backup files, so the
  desktop and phone share it (the one saved last wins).
- **No personal details in the code.** Accounts, budgets and bills are entered in
  the app and saved on the device. The examples and test data are fictional.
- **Backups are yours to keep.** Settings → Export backup saves a
  password-encrypted file with everything. Clearing the browser's site data
  deletes the app's data, so export a backup now and then.
- **Optional app lock.** Settings → App lock asks for Face ID / fingerprint (a
  passkey kept on the phone) before the app opens, and again after 5 minutes
  away. A backup PIN, stored only as a salted hash, works if Face ID /
  fingerprint doesn't. It locks opening the app; it does not encrypt the data,
  and it is never put in sync files.
- **Privacy policy:** [privacy.html](https://tomboydery.github.io/finance-pocket/privacy.html)
  covers both apps, including the optional Google Drive sync and bank connection.
- **Terms of use:** [terms.html](https://tomboydery.github.io/finance-pocket/terms.html)

## Install on a phone

1. Open the app's address (the GitHub Pages link for this repository) in Safari
   on iPhone or Chrome on Android.
2. iPhone: Share → **Add to Home Screen**. Android: menu → **Install app** (or
   **Add to Home screen**).
3. Open it from the home screen. After the first visit it works offline.

Data is per browser and per device: what you import on the phone is not on
your laptop. Use a sync file to move it (below).

## Syncing with the desktop Finance app

The phone and the desktop Finance app (Finance-App) exchange transactions
through one password-encrypted file; there is no server in between.

**Through Google Drive, by signing in** (no Drive app needed on the computer):

1. Once, in Google Cloud (console.cloud.google.com), under your own account:
   create a project, enable the **Google Drive API**, set up the sign-in screen
   (Google Auth Platform) with only the `.../auth/drive.file` permission, and
   publish it. Create two clients: a **Web application** with the authorized
   JavaScript origin `https://<your-github-name>.github.io`, and a **Desktop app**
   (download its JSON).
2. Phone: Settings → Google Drive sync → **Connect Google Drive**, paste the Web
   application's Client ID, then **Sync with Google Drive**.
3. Desktop: Transactions tab → Sync with Finance Pocket → choose the Desktop app
   JSON → **Sign in with Google**.

Both apps then share a **Finance Sync** folder in your Drive. The phone writes
`finance-pocket-sync.json` and the desktop `finance-desktop-sync.json`; each
file is encrypted with your sync password before it is uploaded, and the
`drive.file` permission lets the apps see only the files they created. Tap
**Sync with Google Drive** on the phone to get the desktop's changes and upload
the phone's; the desktop checks when it starts and on **Sync now**. Google asks
the phone to confirm your account about once an hour.

**Through a folder synced by Google Drive for desktop** (steps in Finance-App's
README):

- **Phone → desktop:** Settings → Export backup / sync file → share to Google
  Drive, into the sync folder. The desktop app imports the newest phone file
  there when it starts or refreshes.
- **Desktop → phone:** the desktop keeps `finance-desktop-sync.json` in the same
  folder. On the phone, Settings → Import sync file → pick it from Google Drive.
- The password is asked once each time the app is opened and kept in memory
  only, never saved.

**By hand:** move the exported file to the computer any way you like (AirDrop,
email to yourself) and use Transactions tab → Sync with Finance Pocket → Import
into history; in the same panel, Prepare sync file makes one for the phone.

Rules, the same on both sides:

- Transactions are matched on account, date, description and amount. Two
  identical transactions on one day are numbered, so both are kept.
- New transactions are added; nothing is deleted by a sync.
- When both sides have categorized a transaction, the most recent edit wins. An
  unreviewed suggestion never replaces a category someone chose. Desktop rows
  confirmed without a category arrive on the phone as suggestions to review, and
  a phone suggestion not yet reviewed stays to review after a round trip.
- Comparable home sales are added both ways (matched on address, sale date and
  price). Editing or deleting a sale on one side does not carry over.
- Budgets (for all accounts and per account) and the desktop's monthly savings
  goal travel as one set: the side where they were changed last wins. Budgets
  not changed since this arrived give way to changed ones, or fill a side with
  none.
- Fixed bills travel as one list in the same way: the side where the list was
  changed last wins.
- Accounts and loan details are not synced.

The file is encrypted with AES-256-GCM using a key derived from your password
(PBKDF2-SHA256, 600,000 iterations). Without the password it cannot be read,
and a changed file is rejected. The password cannot be recovered.

## Using it

1. **Import** a CSV export from your bank (Transactions → Import CSV) and pick
   which account it came from. Semicolon, comma and tab separated files work,
   with Danish headers (Dato, Tekst, Beløb, Saldo, Valuta) and number formats
   (`-1.234,56`). Importing an overlapping export again only adds the new rows.
2. **Review** the suggested categories: tap a transaction to change it (and
   optionally every transaction with the same description), or accept all.
3. **Overview** shows the period's income, spending, net and savings rate, where
   the income went, spending per category and the change from the period before.
   Choose **Week**, **Month** or **Year** at the top: a week is an ISO week
   (Monday to Sunday, numbered as in Denmark), and the current year is "so far",
   compared per category with the same dates last year. Transactions and Budget
   follow the same choice.
   Transfers between your own accounts are not counted as income or spending.
   The account chips show every account or one; Budget follows the same choice.
   For one account, money moved in from your other accounts is a transfer, so an
   account paid for by transfers shows spending but no income.
   For the Offset account a **Savings** tile shows how much its balance changed:
   the balance after the latest transaction minus the balance at the end of the
   period before (a rolling figure for the current period). When the credit
   line was opened within your history (its first balance is 0), the savings
   count from fully drawn: the BoligPrioritet credit balance set under Home.
4. **Budget** compares each category's spending with its monthly budget and
   forecasts fixed bills. Under All accounts and Offset, an **Offset savings**
   tile shows the Offset balance change (as on the Overview) against the
   monthly savings goal, scaled to a week or a year like the budgets. Set the
   goal with the button under the tile; it syncs with the desktop's Income &
   Savings tab (the side changed last wins, as for the budgets).
   Each account can have budgets of its own: choose the account (for example
   Common) and tap Edit budgets. All accounts then shows
   the total of the accounts' budgets per category. Tap **Set budget** or
   **Edit** next to a category to set just that one.
   Budgets are monthly: a week gets 12 ÷ 52 of them, a past year 12, and the
   current year one for each month so far.
   Settings → Netted categories combines a category's money in and out (for
   example work expenses that are paid back) per account and month; only the
   difference counts, as a cost or income in a category you choose.
5. **Home** projects your Totalkredit and BoligPrioritet loans month by month,
   shows your loan-to-value (LTV) today and the month it reaches 80%, with a
   choice of yearly home-price growth (flat by default). Add sales of similar
   homes by hand, by pasting a table of sales (comma, semicolon or tab separated,
   with a header row naming the sale date, living area and price; family sales,
   "Fam. Salg", are left out unless you tick the box) or by pasting Boliga's
   sold-homes list to estimate the value
   and the chance your LTV is already 80% or less, P(LTV ≤ 80%). Loan details
   can be imported from Finance-App's `personal_settings.json`; the BoligPrioritet
   interest uses your Offset account balance from your transactions, and a
   monthly table works out what the bank should charge from its daily balances.
6. **Settings** holds accounts, fixed bills (or import them from Finance-App's
   `personal_settings.json`; only the bills are read), theme, backup and delete.

"Try example data" on the first screen loads fictional transactions; remove them
from Settings.

## How the numbers are calculated

`js/core.js` is a port of `finance_core/budget.py` from Finance-App,
`js/mortgage.js` of `finance_core/mortgage.py`, and `js/csv.js` of the
bank-export loader in `utils/categorizer.py`:

- Income: positive amounts that are not transfers (category or type "Transfer").
- Spending: negative amounts outside the Transfer and Salary categories.
- Savings rate: (income − spending) ÷ income.
- Budget: per month, the net amount of "Expense"-type transactions in each
  category (refunds reduce it), against that category's monthly budget. For one
  account, only its transactions and its own budgets count; for all accounts,
  the budgets are the sum of each account's budgets (or the single set of
  budgets, if no account has its own yet).
- Weeks and years (`js/period.js`): the same rules over the period's dates. A
  week's budget is the monthly budget × 12 ÷ 52; a year's is × 12, or × the
  months so far (counting this one) for the current year.
- Transactions in an account named "Offset" get the type Savings.

Known differences from the Python app, all in input handling:

- An amount without a comma, like `12.50`, is read as 12.5; the Python loader
  reads it as 1250. Danish formats are read the same way by both.
- Rows whose date is written differently from the first row (`03.10.2026` after
  `01-10-2026`) are kept; the Python loader drops them.

Loans and LTV:

- Totalkredit is an annuity loan, with bidrag (a yearly % of the balance) paid on
  top. Given the original loan, first payment date and payments a year, today's
  balance is worked out from the payment schedule, payments fall only in their
  months (quarterly: every third month), and a yearly schedule runs from the
  loans' start (one period before the first payment).
- BoligPrioritet charges interest on its balance minus your offset savings, plus
  a provision fee on the whole credit, and is interest-only until the date you
  enter, then an annuity over the years left.
- The Offset account is the BoligPrioritet credit line: its balance is negative
  by what is owed, so the offset is the credit minus that. Interest by month:
  each day's closing amount owed × rate ÷ 365 (or 360), plus credit × fee ÷ the
  same days. Same-day transactions are put in order from their balances.
- Value from comparable sales: a weighted average kr/m² times your living area.
  Each sale's weight is e^(−months ago/24) × e^(−km away/5) × (0.2 + 0.8 × how
  similar it is), lowered when its price is far from its public assessment
  compared with the other sales.
- With your own offentlig vurdering (Home → Edit loans and home) and at least 3
  sales that have one, the value is also worked out as your valuation × the
  weighted median of the sales' sale price ÷ offentlig vurdering (same weights).
  With a valuation year, only sales valued that year count (sales without a
  year count too), since valuation rounds differ. The two values are mixed by
  how tightly each method's sales agree (inverse variance), and so is the spread.
- Boliga's lists don't show offentlig vurderinger, so "Paste a list of sales"
  has a separate box for them: one per line, `address; vurdering; year`
  (semicolons, tabs or `|`; year optional). Each is matched to the new and saved
  sales by street, number, floor and door (postcode, town, case and punctuation
  don't matter), and the box can be used on its own.
- "Look up offentlig vurderinger" fills in the sales that have none from
  Datafordeler, with a free key from portal.datafordeler.dk: the address in DAR
  (street, number, floor, door and postcode), its property (BFE) in EBR, and its
  valuations in VUR; your vurderingsår when the property has one, otherwise the
  newest, and within a year the latest update. `js/vurlookup.js` ports the
  desktop's `finance_core/vur_lookup.py`. The key travels in the encrypted sync
  file, so saving it on either device sets up both; forgetting it on one device
  leaves the other's.
- Loans and home has your address and "Look up my offentlig vurdering": the same
  lookup for your own home (the newest valuation), so the sales are then looked
  up for the same vurderingsår.
- "Only use sales in postcode" leaves out sales whose address has another
  postcode (the last four-digit number), or none. They stay saved and come
  back when you clear it.
- P(LTV ≤ 80%) treats the value as normally distributed around that estimate,
  with a spread of the weighted spread of the sales' kr/m² (at least 5%), or the
  mixed spread when both methods are used.
- The calibrated value blends your own estimate with the sales value, giving the
  sales 10% weight per sale up to 75%.
- The LTV forecast divides each month's projected loan balance by the home value
  grown at the chosen yearly rate. It assumes the rates and payments stay as
  entered.

## Development

No build step and no dependencies: plain HTML, CSS and JavaScript modules.

```sh
npm test                 # node --test, needs Node 20+
python3 -m http.server   # then open http://localhost:8000
```

`tests/parity.test.mjs` checks the JavaScript against results produced by the
Python originals on synthetic data. Regenerate them after changing a
calculation in Finance-App:

```sh
python tools/make_fixtures.py /path/to/Finance-App
```

`tests/sync.test.mjs` decrypts a file encrypted by the Python app and checks
that both apps compute the same transaction keys. The file the Python tests
decrypt is made with `node tools/make_desktop_fixture.mjs OUTPUT.json`.

When you change any file the app loads, bump `VERSION` in `sw.js` so installed
copies pick up the update.
