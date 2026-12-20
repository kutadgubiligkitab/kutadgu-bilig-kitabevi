# Admin rebuild plan

Approved plan for replacing `admin.html` with a new, very simple admin page.
Read this first when continuing the work in a new chat.

## Goals

- The owner runs the store alone, mostly from a phone, and is not technical.
- Phone first, big tap targets (44px or more), plain Uyghur wording.
- No technical words on screen: no IDs, slugs, URLs, JSON, raw values or revision numbers.
- No emojis and no star icons.
- At most six sections in the menu.
- Same backend: reuse the existing Supabase functions, tables and Worker endpoints. No schema
  changes, and no change to how prices, orders, payments or member data are saved.
- Build it as a new page next to the old one. The old admin stays reachable at a hidden address
  until the owner approves the new one; then the old one is removed.
- Every confirmation is an in-page Uyghur box, never a browser pop-up. Deleting a book always
  offers «يوشۇرۇش» first.

Mockups (static HTML, made-up data): `docs/admin-mockups/mock.html`. Open it with `?s=<screen>`,
where screen is one of `menu`, `books`, `confirm`, `sets`, `editor`, `orders`, `order`, `members`,
`site`, `stats`, `settings`. It is responsive: check it at 390px and 1440px wide.

## The six sections

On a phone the sections sit in a bottom bar; on desktop in a side menu. Waiting items show as a
small number on the menu (new orders, books waiting for approval, reviews waiting). These badges
replace the old notification bell.

### 1. Books (كىتابلار)

Four tabs:

- **All (ھەممىسى).** One search box (title, author or ISBN), a filters button and
  «يېڭى كىتاب قوشۇش». Each row shows the cover, title, author, price and stock («تۈگەپ كەتتى» in
  red when stock is 0; hidden books are dimmed and marked). Tapping a row opens the editor. The ⋮
  menu on a row holds hide and delete.
  - Filters sheet: category, visible or hidden, recommended, new, and missing cover / author /
    category / price (the old quality chips).
  - The + menu holds "add many books from a spreadsheet" (the existing CSV/Excel import with its
    template download).
  - The ⋮ menu at the top holds "download CSV".
  - A "select" mode holds the bulk actions: bulk price change, bulk reset to the original price,
    and bulk visible / recommended / new.
- **Categories (تۈرلەر).** Add, rename, hide, order categories, and move books between categories.
- **Sets (يۈرۈشلۈك).** Each set shows its volumes and the total of their prices. Create a set, attach
  existing books as volumes, order the volumes, publish or hide. There is no set price field: a
  set's price is always the sum of its volumes (already true in the old admin since PR #425).
- **Waiting approval (تەستىق).** Staff-submitted books to approve, edit or reject.

### Book editor (one editor only, no quick edit)

- Top: the cover with one button «مۇقاۋىنى ئالماشتۇرۇش» (this is also where a broken or missing
  cover is fixed), then title, author, category, price, stock, and switches for visible,
  recommended and new.
- Folded under «تېخىمۇ كۆپ ئۇچۇر»: description, ISBN, publisher, year, pages, size, cover type,
  inner print, translator(s) and extra authors, extra pictures, sale-status mode, sold count,
  original price (set / reset), price history and price rollback, and free reading (PDF upload,
  publish, hide, lock, cancel, retry).
- Save and cancel stay at the bottom of the screen.
- Keep the existing duplicate check when adding a book and the title/author suggestions.

### 2. Orders (زاكازلار)

- Status tabs use the existing status names (`ORDER_STATUS_LABELS` in `admin.js`):
  تەييارلاندى (new orders), جەزملەشتۈرۈلدى, تەييارلىنىۋاتىدۇ, كارگوغا بېرىلدى, تاماملاندى,
  بىكار قىلىندى, and «ھەممىسى». One search box (order number, name or phone).
- Each row: customer, city, number of books, time, total, status.
- Order detail: customer, phone, city, address, delivery method (translated, never the raw value),
  time; Call and WhatsApp buttons; the books with quantities and prices, and the total; a status
  picker. Saving a status asks first in an in-page box. Status saving uses the existing code path
  unchanged.

### 3. Members (ئەزالار)

Three tabs:

- **Members.** Search (name, phone or email) and filters "has books in cart" and "suspended". Each
  row: name, city, number of orders, a cart badge, a suspended badge. The member detail screen
  shows contact details, orders, the member's cart, suspend or restore (in-page confirm), and the
  member's cart sharing switch (see decisions).
- **Reviews and reports.** Moderate reviews and replies, delete, reported content, and author
  writing bans.
- **Website feedback.** The feedback inbox.

### 4. Site content (تور بەت مەزمۇنى)

Four cards, one save button each:

- Announcement bar: on/off and the text. If several or scheduled messages are in use, keep them
  under "more" on this card.
- Homepage pictures: the three pictures, plus the "since 2013" line, the homepage description and
  the picture speed under "more".
- About text.
- Shop hours, shown in 24-hour time.

The free-reading notice text also lives here.

### 5. Statistics (ستاتىستىكا)

- Period: today, 7 days, 30 days.
- Four numbers: visits, book views, add to cart, WhatsApp orders.
- One daily visits chart.
- Most viewed books.
- Searches with no results (short list of the words customers searched for and did not find).

### 6. Settings (تەڭشەكلەر)

- Maintenance mode.
- Two-step login.
- Staff accounts (add, stop, restart; status in Uyghur, never "active/inactive").
- The global cart sharing switch.

Login, password reset, the two-step gate and the idle lock stay as they are, shared with the old
admin.

## Old admin features: kept, moved or removed

### Kept

- Login, password reset, two-step login gate, idle lock.
- Add, edit, hide and delete a book; duplicate check on add; title/author suggestions.
- Category management.
- Approving, editing and rejecting staff-submitted books.
- Orders list, search and status change.
- Member directory, member cart view, suspend and restore.
- Maintenance mode, two-step login setup, staff accounts.
- Homepage pictures, About text, shop hours.
- Cart sharing permissions (moved into the member detail and Settings, see decisions).
- Statistics: visits, book views, add to cart, WhatsApp orders, daily chart, most viewed books,
  searches with no results.

### Moved

| Old feature | New place |
|---|---|
| Quick edit | Merged into the single book editor |
| Cover repair section (ID/ISBN lookup and rebind) | The cover button in the book editor |
| "Last import, missing cover" queue | The "missing cover" filter in Books |
| Quality chips | The filters sheet in Books |
| Bulk actions, bulk price change, bulk reset to original price | Select mode in Books |
| Single book: set / reset original price, price history, price rollback | Book editor, "more details" |
| Spreadsheet import and template download | Books + menu |
| Download CSV | Books ⋮ menu |
| Multi-volume sets | Books → Sets tab |
| Books waiting approval | Books → Waiting approval tab |
| Free reading (PDF upload, publish, hide, lock, cancel, retry) | Book editor, "more details" |
| Free-reading notice text | Site content |
| Reviews, replies, reported content, writing bans | Members → Reviews and reports tab |
| Website feedback | Members → Website feedback tab |
| Notification bell | Number badges on the menu |
| Homepage picture speed, "since 2013" line, homepage description | Homepage pictures card, under "more" |
| Per-member cart sharing switch | Member detail screen |
| Global cart sharing switch | Settings |

### Removed

| Old feature | Why |
|---|---|
| "Import current books" (copy `catalog.js` into the database) | Overwrote real books with sample data. Already removed in PR #423. |
| Set price field | A set's price is the sum of its volumes. Already removed in PR #425. |
| Overview section | Its numbers repeat elsewhere; the counts become menu badges. |
| Raw statistics activity log and "raw records" tab | Technical, not useful to the owner. |
| "View → cart → WhatsApp" chart and the explanatory paragraphs | Hard to read; the four numbers cover it. |
| 3-hour visit note | Technical. |
| Visit countries | Almost no data (see decisions). |
| Separate cover-repair section | Covered by the editor's cover button. |
| Browser pop-up confirmations | Replaced by in-page Uyghur boxes. |
| Emojis and the star icon | Design rules. |
| Gift books (the «ھەدىيەلىك كىتاب» checkbox and the gift shelf admin) | Never used (see decisions). |

## Decisions

- **Gift books: removed.** The checkbox goes from the editor and no gift controls are built in the
  new admin. Leave the `gift_book_offers` table and its data untouched (it was empty when checked).
  Removing the homepage gift shelf code is a separate decision; do not change public pages as part
  of the admin rebuild.
- **Cart sharing: kept.** The per-member switch goes in the member detail screen; the global switch
  goes in Settings. Current permissions stay exactly as they are (global off, one member allowed
  when checked). Use the existing functions `admin_cart_share_state`, `admin_set_cart_share_grant`
  and `admin_set_cart_share_global`.
- **Statistics:** keep "searches with no results"; remove visit countries from the screen. The
  underlying data and functions stay.
- **Sets:** no set price anywhere. Note that `admin_save_book_volume_group` treats a missing
  `complete_set_price` as NULL, so every admin save stores NULL. All sets had NULL when checked.

## Build steps (each PR safe to deploy on its own)

1. **New page shell.** Add `admin-new.html`: not linked anywhere and marked noindex. It reuses the
   existing login, two-step and idle-lock code, and has the six-section menu, the in-page confirm
   box, and a read-only books list. The old admin is untouched. Tests: non-admins blocked, two-step
   required.
2. **Book editor.** The single editor, hide and delete with in-page confirm, and cover upload
   through the existing Worker endpoint (`cloudflare/r2-cover-upload.js`). Reuse the existing save
   code so prices and stock are saved exactly as now; add a test that the new editor sends the same
   data as the old one.
3. **Books tabs.** Categories, sets (no set price field), waiting approval, the filters sheet, bulk
   price and reset, spreadsheet import.
4. **Orders and Members.** Orders with status change; members with cart view, suspend and the cart
   sharing switch; reviews and reports; feedback. Same database functions, so order and member data
   are saved the same way.
5. **Site content, Statistics, Settings** (including the global cart sharing switch).
6. **Switch-over for owner testing.** `/admin` opens the new page; the old admin moves to a hidden
   address. Update the Worker routes and their route test (`scripts/worker-route-table-tests.js`),
   and add a link between the two pages.
7. **Remove the old admin** after the owner approves: delete the old page, its unused modules and
   their tests, replacing each retired test with one for the new page.

A hidden address only keeps the old admin out of sight; security still comes from login, two-step
login and database permissions, none of which change.

## Deploy pattern (for each PR that changes the site)

After merging a site change, open a small PR that pins `EXPECTED_SHA`, the checkout `ref`, the
confirmation value and the release `--message` in `.github/workflows/deploy-production.yml` to the
merge commit, merge it, then dispatch "Deploy production (manual)" with the 7-character
confirmation and poll the run until it finishes. Verify the served files match the merge commit.
