# My Property Box: new website

Static site. No build step.

**Addresses have no `.html`.** The files are `sell.html` and so on, and the Node server serves them at `/sell`. An old
`/sell.html` address 301-redirects to `/sell` and keeps its query string (`/index.html?intent=sell` goes to
`/?intent=sell`), so bookmarks and search rankings carry over. Links, canonicals and the sitemap are all clean, and
`tools/seo-check.js` fails if an internal link ends in `.html`. A property is `/property?id=<id>`. The files below are
listed by file name.

| Page | Purpose |
|---|---|
| `index.html` | Homepage: valuation form (hero), property search and new listings, free tools, areas |
| `sell.html`, `let.html` | Lead-gen landing pages for vendors and landlords (valuation forms, `?loc=` pre-fills the area) |
| `vendors.html` | Vendor guide: a five-step "offer accepted, what happens next" journey (conveyancing, mortgage lender, surveys, exchange, completion), tips, a moving-out checklist, FAQ and a valuation form. General guidance, so it needs the team's sign-off |
| `landlords.html` | Landlord route: service comparison (Let only / Rent collect / Fully managed), "switching agents is easy", compliance check |
| `hmo.html`, `student.html` | HMO landlord guidance and lead form; live student listings and a rental-appraisal form |
| `estate-agents-<town>.html`, `areas.html` | 16 town pages (local listings, nearest office, lead form, FAQ) and the "Areas we cover" index, whose "Find your local team" cards show an area photo, tap-to-call, a callback button and the towns each office covers (photos are stand-ins, set in `AREA_PHOTOS` in `tools/build-pages.js`) |
| `contact.html`, `about.html`, `tenants.html` | Replace the old-site contact, about and tenants pages: enquiry form and office numbers, company overview, renting guide |
| `privacy.html`, `cookies.html`, `terms.html`, `complaints.html` | Legal pages copied from the old site: privacy summary plus the full PDF (`assets/legal/privacy-policy.pdf`), cookies, website terms, in-house complaints procedure |
| `careers.html` | Careers (no vacancies listed) |
| `meet-the-team.html` | **Private (unlisted) page.** Team cards, filled from `content/team.json`. See "Meet the team and Ben's message" below |
| `properties.html` | Property search (grid, map, filters, saved homes, alerts) |
| `property.html` (served at `/property?id=<id>`) | Property page: gallery, 360 tour, map, cost guide, viewing booking, lead capture |

The nav has three dropdowns (Sell, Let, Landlords) plus Areas we Cover, Property Search and the Free Valuation button.

### Navigation

The menu is identical on every page, so it has one source of truth: `MENU` in `tools/sync-nav.js`. To add or rename a
link, edit it there and run:

```
node tools/sync-nav.js
node tools/build-pages.js
```

Run `sync-nav.js` first: it rewrites `<nav id="menu">` in every `*.html` (the header button keeps its page-specific
target) and adds the footer's Vendor guide link, and the generator copies the header and footer from `sell.html`.
The current page is marked up in `common.js` (`aria-current`), and a test fails if any page's nav drifts from the source.

### Generated pages

The town pages, `areas.html`, `vendors.html`, `hmo.html`, `student.html`, `contact.html`, `about.html`, `tenants.html` and the six
document pages (`privacy`, `cookies`, `terms`, `complaints`, `careers`) are **generated**.
Edit `tools/build-pages.js` (town list, copy, FAQs, office assignments), then run:

```
node tools/build-pages.js
```

Never edit those HTML files by hand, as the next run overwrites them. The generator copies the header and footer from
`sell.html`, so change the footer in the six hand-written pages (`index`, `sell`, `let`, `landlords`, `properties`,
`property`) and re-run it. Behaviour lives in `town.js` and `town.css`.

### Meet the team and Ben's message

`meet-the-team.html` and the "A word from Ben" section on `about.html` are built from `content/team.json`:

- `ben`: `name`, `role`, `photo` (a path such as `assets/team/ben.jpg`) and `message` (a list of paragraphs).
  The About section stays hidden until Ben has a name and at least one paragraph, so nothing is made up.
- `members`: one object per person, with their name, role, office, photo and short bio. Put photos in `assets/team/`.

Edit the file, run `node tools/build-pages.js`, then commit.

The team page is **unlisted, not password protected**. It is `noindex`, has no canonical, is left out of the sitemap
and is not linked from the nav or footer, but anyone with the address can open it. To publish it later: remove it from
`PRIVATE_PAGES` in `server/seo.js`, drop `noindex` from its entry in `tools/build-pages.js`, link it from the
footer or About page, and rebuild.

### Content notes

- The sales page has a "Services under one roof" block and an "Auction in another box" block (with the I Am Sold
  Modern Method of Auction wording supplied by the business) plus an auction FAQ.
- Financial Services has been removed from the site. The landlords page has a "Free management review" tile in its place.
- The business cannot give mortgage advice, so no page offers it (no "Financial" tile on the sales page, no "Speak to a
  mortgage adviser" button or buyer-position option on property pages). The calculators and "not mortgage advice"
  disclaimers stay. `seo.test.js` fails if mortgage advice is offered again.
- Property totals are not advertised. A count appears only after a visitor narrows a search.
- **Local team cards** (areas and contact pages) show each office with an area photo, tap-to-call, a callback button
  and the towns it covers. The extra major towns (Harrogate, Scarborough and so on) are listed in `OFFICE_EXTRA` in
  `tools/build-pages.js`; each Cumbria card names only its own town (Carlisle, Penrith or Kendal).
- **Property brochure.** The property page button is "Print brochure". It asks for A4 or A3 (landscape), then builds
  a 3 to 4 page brochure in `brochure.js` / `brochure.css` (cover, details, floor plan or gallery, location) from the
  listing's own photos, description, features and plans, and opens the browser's print dialog (save as PDF there).
  Nothing is stored. Only when the visitor presses "Create brochure" does the browser ask OpenStreetMap (Overpass) for
  nearby stations, schools and supermarkets; if that free service is busy the brochure simply leaves those out. The
  mirrors are listed in `OVERPASS` in `brochure.js` (EU-hosted only) and the privacy page says what is sent.
- **Address picker.** When a full UK postcode is typed into any valuation, appraisal or review form, `address.js`
  lists the addresses at that postcode in a dropdown, with a "My address isn't listed" manual fallback, and fills the
  `address` and `postcode` fields. Addresses come from the free HM Land Registry Price Paid open data, so only homes
  sold since 1995 appear and the fallback is always offered; attribution (Open Government Licence v3.0) is shown
  beside the picker and in the privacy policy. `lookup()` in `address.js` is the single function to swap for a paid
  full-PAF provider such as getAddress.io or Ideal Postcodes.
- The accent is the logo mint (`--acc`). Small text uses `--acc-t` (navy on light backgrounds) so it stays legible.
  Change both in the theme tokens at the top of `styles.css`.

## Run locally

Serve the folder over HTTP (the pages load `data/*.json`, so `file://` will not work). To get the
viewing-time picker as well, use the bundled server (Node 18+, no dependencies):

```
DIARY_MODE=demo node server/server.js        # PowerShell: $env:DIARY_MODE='demo'; node server/server.js
```

then open http://127.0.0.1:8080. Any static host (`npx serve .`) also works; the property page then simply
shows the plain date/time enquiry form instead of the picker.

## Viewing diary and bookings

The property page can offer real viewing times based on the negotiators' diaries.

- **Server side only.** The browser calls `GET /api/availability?property=<id>` and `POST /api/viewings`.
  CRM logins are read from environment variables (see `server/.env.example`) and never reach the site files.
  A static site cannot hold credentials, so do not put them in any `.js` or `.html` file.
- **Geo-aware slots** (`server/engine.js`, `server/geo.js`). Existing appointments are geocoded from their
  postcodes. Each slot is padded by estimated travel time from the previous and next appointment (or from the
  nearest office for the first of the day), and a slot is marked "team already in the area" when a negotiator is
  within ~3 miles around that time. Only postcodes (or outcodes with `GEOCODE_PRECISION=outcode`) are sent to
  postcodes.io. Other clients' addresses and negotiator names are never exposed to the browser.
- **Booking requests.** A request re-checks availability, then records the lead (`server/data/leads.jsonl`), places
  a temporary hold so the slot is not offered twice, and sends it on by email and `LEAD_WEBHOOK_URL` (see Lead
  capture). The visitor is told the time is *requested* and the team will confirm. The diary adapter itself never
  writes to the CRM; website requests reach Veco through the separate CRM adapter below.
- **Veco CRM adapter** (`server/veco-crm.js`, off until configured). When a request comes in, it creates a Veco
  **contact** (address filled in where known, existing contacts reused), a **lead**, a note, and a sales or lettings
  **opportunity** for viewings and appraisals. **Appraisal (valuation) requests also get a Pending "Market Appraisal"
  diary entry** at the right office, built from the day and time of day the visitor prefers; viewings never get a diary
  entry, and callbacks and general enquiries are contact + lead only. It is additive: the private log and staff email
  still happen, the staff email says whether Veco was updated, and a Veco failure never fails the visitor's request
  (3 failures in a row pause the sync for a minute; `VECO_SYNC_PER_HOUR` caps volume). Outcomes are logged to
  `veco-sync.jsonl`. Settings: `VECO_CLIENT_ID`/`VECO_CLIENT_SECRET`, one `VECO_OFFICE_<OFFICE>` per office, and
  `VECO_APPRAISER_DEFAULT` for diary entries (see `server/.env.example`; `node server/veco-check.js` lists the office
  ids). Veco has no delete endpoints, so test with one staff-owned request first. It is tested against a fake Veco
  (`server/test/veco-crm.test.js`) only: the live opportunity payload and whether Veco emails diary attendees are
  unverified, which is why the visitor is not attached to the diary entry unless `VECO_APPRAISAL_ATTACH_CONTACT=1`.
- **Per-CRM adapters** (`server/diary/`):

| Source | State |
|---|---|
| Demo (`DIARY_MODE=demo`) | Deterministic sample diaries, clearly labelled "Demo availability" on the page |
| Veco | Read-only adapter built from the Veco Plus scheduler API, used only for properties whose feed `source` is `veco`. Veco's identity server advertises the `client_credentials` grant and the `scheduler-service` scope, but a client must be issued by Veco (`VECO_CLIENT_ID`, `VECO_CLIENT_SECRET`). Then run `node server/veco-check.js` to confirm the token and list the staff ids for `VECO_RESOURCE_IDS` (and the Veco office ids for the CRM). Bookings are still recorded as requests, not written into the Veco diary; website requests reach the Veco CRM through the separate adapter (`VECO_CRM` settings in `server/.env.example`) |
| Jupix, MRI, Cumbria offices | No adapter yet (needs their API access); these properties fall back to the plain enquiry form |

  Add a source by creating `server/diary/<name>.js` that exports `{ name, configured(), getBusy({ fresh }) }`
  (`getBusy` resolves to the negotiators and their events, as in `mock.js` / `veco.js`), and choosing it in
  `server/diary/index.js`.
- **Tests:** `node --test --test-concurrency=1 server/test/engine.test.js server/test/api.test.js server/test/veco.test.js server/test/veco-crm.test.js server/test/mail.test.js server/test/leads.test.js server/test/leads-cap.test.js server/test/seo.test.js server/test/redirects.test.js server/test/refresh.test.js server/test/siteconfig.test.js feed/test/rightmove.test.js feed/test/sync-source.test.js`
- **Deploying:** run behind HTTPS with `HOST=0.0.0.0` and `TRUST_PROXY=1`. Keep `server/.env` and `server/data/`
  private (they are in `.gitignore`, and the server refuses to serve `server/`, `feed/` and dotfiles).
- Unverified until tested on real Veco data: recurrence numbering, time zone handling of repeating events and
  all-day event representation.

## Property feed

`feed/sync.js` writes `data/properties.json` (search) and `data/p/<id>.json` (one file per property page)
from two sources, merged and de-duplicated:

- **`site`**: the live mypropertybox.co.uk listings, which already merge the CRMs (Jupix, Veco, MRI).
- **`rightmove`**: the public Rightmove branch pages for **Carlisle (90144)** and **Penrith (90147)**: sales
  (including sold STC) and lettings (including let agreed), with photos, floorplans, EPC, key features and 360 tours.
  Rightmove listings link back to their Rightmove page ("View on Rightmove").

```
node feed/sync.js                          # both sources
node feed/sync.js --adapter=site           # one source only
node feed/sync.js --full                   # ignore the detail cache and refetch every listing (FEED_FULL=1 does the same)
node --test feed/test/rightmove.test.js    # adapter tests
```

- **Every listing is refreshed at least once a day.** Each run re-reads the Rightmove search pages (so new, price-changed,
  sold STC, let agreed and withdrawn listings show up straight away) and refetches the detail page of any listing that
  changed. Cached details also expire after 24 hours (`FEED_DETAIL_MAX_AGE_HOURS`), and the daily run at 04:23 UTC
  refetches everything from scratch, so reworded descriptions, new photos and floorplans arrive within a day. A
  listing that disappears from Rightmove is removed from the site on the next run. A full Rightmove refresh takes
  about a minute; a normal run takes a few seconds.
- **Schedule.** `.github/workflows/pages.yml` runs `node feed/sync.js` twice an hour (`7,37 * * * *`, off the busy
  :00 and :30 marks) plus the daily full refresh (`23 4 * * *`), and redeploys. Listings are not committed back, so
  the repo history stays small. A failed scheduled refresh skips the deploy, so the live site keeps its last good
  data. On a push, a failed refresh falls back to the committed `data/`. Run it on demand from the Actions tab
  (**Run workflow**, tick **full** to refetch everything). The deploy step retries up to three times, because GitHub
  sometimes cannot see a freshly uploaded artifact for a second or two.
  - GitHub cron is best effort: it delays or drops runs when busy (in practice the preview refreshes a few times a
    day, not every 30 minutes) and switches scheduled workflows off after 60 days with no repository activity.
  - For Render, Azure or self-hosting, set `FEED_REFRESH_MINUTES=30` and the server refreshes itself every 30
    minutes (see "Hosting"), or run `node feed/sync.js` from cron or Task Scheduler instead. The 24-hour detail
    expiry applies there too, so no extra setting is needed for the daily full refresh.
- **More Rightmove branches.** Set `RIGHTMOVE_BRANCHES="90144:Carlisle,90147:Penrith,<id>:<name>"`. The branch id is
  the number at the end of the branch's Rightmove URL.
- **Safe by design.** The Rightmove adapter identifies itself, waits at least 0.8s between requests, retries
  politely and caches details. If Rightmove blocks a request, changes its page format or returns an incomplete
  list, that branch keeps its previous listings (a `::warning::` appears on the Actions run) and nothing else is
  affected. Listings kept this way are only as fresh as the last good run, so check the Actions log if the
  Cumbria listings look out of date.
- **Terms.** Rightmove's terms restrict automated collection of its site, and the page markup can change without
  notice. Treat this as a stop-gap. The dependable source is your CRM's own feed (Reapit or Jupix for Cumbria),
  added as another adapter in `ADAPTERS` in `feed/sync.js` that returns `{ list, detail }` in the normalised shape
  described at the top of the file. That needs the vendor's API credentials and documentation.
- Where a feed leaves the rent frequency blank, a rent under £300 is treated as weekly (student lets).

## Hosting

**GitHub Pages preview** (current test link): `.github/workflows/pages.yml` publishes the static site on every push and
whenever the feed refresh runs (see "Property feed"), with `noindex` added. Pages cannot run the viewing API, so property pages show
the plain date/time enquiry form instead of the diary-based time picker. It also has no `robots.txt`, sitemap, old-site
redirects or per-property page tags; those need the Node server (see "SEO and going live").

**Render (recommended while Azure sign-in is blocked)** runs the same files plus the Node server, deployed straight from
the GitHub repo using `render.yaml`. About $7 a month for the Starter service plus $0.25 a month for the 1 GB disk that
keeps leads and the postcode cache across deploys.

1. Sign in at render.com with GitHub and allow it to read `amalloympb/mpb-website-preview`.
2. **New > Blueprint**, choose the repo. Render reads `render.yaml` and creates the service and disk.
3. Once it is live, open the service **Environment** tab and add the real settings (never in code): `SMTP_HOST`,
   `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `LEAD_EMAIL_TO` (and the per-office `LEAD_EMAIL_*`).
   Then delete `DIARY_MODE` so enquiries are emailed and booking times stop being sample data.
4. At launch add `ALLOW_INDEXING=1` and `SITE_URL=https://www.mypropertybox.co.uk`, then point the domain at Render
   (service **Settings > Custom Domains**).

The blueprint sets `HOST`, `TRUST_PROXY`, `DATA_DIR` / `GEOCACHE_FILE` on the disk (`/var/data`), `DIARY_MODE=demo`,
`FEED_REFRESH_MINUTES=30` and the `/api/health` check. Every push to `main` redeploys. Until `ALLOW_INDEXING` is set the
site is hidden from search engines.

**Property feed refresh on a Node host.** With `FEED_REFRESH_MINUTES=30` the server runs `node feed/sync.js` itself a
minute after start and then every 30 minutes (minimum 5), never two at once. A failed run is logged and the previous
listings stay. Works the same on Render, Azure or any other Node host. Leave it unset for local runs.

**Azure App Service** runs the same files plus the Node server, so the viewing-time API works:

```
az login
./deploy/azure-deploy.ps1 -AppName <globally-unique-name>
```

- Needs the Azure CLI and a signed-in account. The script shows the subscription and asks before creating anything:
  a resource group, a Linux App Service plan (default `B1`, `-Sku F1` for the free tier) and a Node 20 web app.
- It zips only what the site needs (pages, `assets/`, `data/`, `vendor/`, `server/` and `feed/` without tests, data or
  `.env`), adds `noindex` (use `-Index` at launch, see "Going live"), deploys, and checks `/api/health`.
  `-PackageOnly` builds the zip and touches nothing in Azure.
- App settings it sets: `HOST=0.0.0.0`, `TRUST_PROXY=1`, `FEED_REFRESH_MINUTES=30`, `DIARY_MODE=demo`
  (`-DiaryMode live` omits it) and `DATA_DIR` / `GEOCACHE_FILE` under `/home/mpb-data`, which survives redeploys. With
  `-Index` it also sets `ALLOW_INDEXING=1` and `SITE_URL` (`-SiteUrl`, default `https://www.mypropertybox.co.uk`);
  without it those two are removed, so re-running without `-Index` puts the site back into hidden-preview mode. The
  optional `-GtmId GTM-53J2272` and `-FeedSourceUrl` set `GTM_ID` and `FEED_SOURCE_URL`
  (see "Go-live settings") and are likewise removed when a re-run leaves them out. HTTPS
  only, TLS 1.2, FTPS off.
- Add CRM secrets afterwards as app settings, never in code:
  `az webapp config appsettings set -n <app> -g rg-mpb-preview --settings VECO_CLIENT_ID=... VECO_CLIENT_SECRET=... VECO_RESOURCE_IDS=...`
- Remove everything when finished: `az group delete --name rg-mpb-preview`.
- **Go-live run sheet:** `deploy/GO-LIVE-RUNSHEET.md` is the ordered checklist for the cut-over (deploy, test, DNS records,
  certificate, go-live settings, SEO, rollback). The run sheet and the domain and DNS notes hold account details, so
  they are git-ignored and kept on the build PC rather than in this public repository.
- Checked without an Azure subscription: the zip builds with Linux-style paths, the extracted package starts with the
  production settings and serves the pages and `/api/health`, and the script stops cleanly when not signed in. It has
  not yet been run against a real subscription.

## Lead capture

All forms (valuation wizard, viewing/question/interest enquiries, sold-property alerts, search alerts, calculators,
the header callback request) post JSON via `sendLead()` in `common.js` to **`POST /api/leads`** on the site's own
server (`server/server.js`). There it is validated, written to the private log (`server/data/leads.jsonl`), and
emailed to the right office (`server/mail.js`).

- **Where the email goes.** Recipients are set only in server settings, never from the form. Each enquiry is routed by
  **office and department** to `LEAD_EMAIL_<OFFICE>_<SALES|LETTINGS>`, e.g. `LEAD_EMAIL_DARLINGTON_SALES`,
  `LEAD_EMAIL_PENRITH_LETTINGS` (offices: `DARLINGTON`, `NEWCASTLE`, `NORTHALLERTON`, `CARLISLE`, `PENRITH`, `KENDAL`).
  - *Office* comes from, in order: the office the form named (town pages, the callback office choice, property
    enquiries and viewings by the property: Rightmove rows by branch, the rest the nearest office), then the
    postcode the visitor gave, then the town they gave (`mail.js` `locateOffice`, which follows the town pages).
  - *Department* comes from the listing type (for sale = sales; to let and student = lettings), the valuation intent
    (sell = sales; let or manage = lettings), the calculator (buying = sales; renting = lettings), the landlord
    compliance check (lettings), or the callback form's "sales or lettings" choice.
  - If the department is not known, the enquiry goes to **both** of that office's inboxes. If the office is not known
    or has no inbox set (Northallerton and Kendal have none yet), it goes to `LEAD_EMAIL_TO`. The office-wide
    `LEAD_EMAIL_<OFFICE>` still works as a fallback for an office without department inboxes. `LEAD_EMAIL_CC` is
    copied on everything. The email says which office and department it is for.
   - **Tenant notices** (the "Giving notice" form on the tenants page) go to `LEAD_EMAIL_TENANT_NOTICE` from every
     office. If that is not set they go to the tenant's office lettings inbox. A notice is refused unless it has a
     name, email, address, a leaving date within two years and the tick confirming notice. It is not copied into Veco.
     The email asks staff to check the sender against the tenancy records and to reply to acknowledge it: the site
     does not email the tenant, who sees a reference and a printable summary on screen.
  **Reply** in the mail client goes to the visitor. Nothing is guessed: with no inbox set, nothing is sent.
- **Mail settings.** Two ways to send. **Azure Communication Services email** (no password to manage, and it keeps
  working when Microsoft turns off basic SMTP sign-in): set `ACS_CONNECTION_STRING` (the resource's connection
  string, which holds its access key), `MAIL_FROM` (an address on a domain verified in that resource) and
  `LEAD_EMAIL_TO`. Or **SMTP**: `SMTP_HOST`, `SMTP_PORT` (587 STARTTLS by default; `SMTP_SECURE=true` for 465),
  `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` (see `server/.env.example`); it refuses to send without TLS, Microsoft 365
  needs SMTP AUTH enabled for the mailbox, and Google Workspace needs an app password. If both are set, SMTP is used.
  If neither suits, point `LEAD_WEBHOOK_URL` at Zapier, Make or Power Automate instead.
- **Safety.** Every lead is logged first, so a mail failure never loses one. A mail failure is logged and the
  visitor still sees success. Limits: 10 leads per IP per 10 minutes (`RATE_LEADS`) and 200 emails per hour overall
  (`RATE_LEADS_GLOBAL`), after which leads are logged but not emailed. Bodies over 32 KB, unknown lead types, a
  missing consent tick or no valid email or phone are refused.
- **Preview mode.** With `DIARY_MODE=demo` leads are only logged and the page says it is a preview. On a static host
  with no server (the GitHub Pages preview) `/api/leads` does not exist, so the forms log the payload to the console
  and send nothing. To post from a static site to a server elsewhere, set `LEAD.endpoint` in `common.js` to that
  server's full `/api/leads` URL and set `ALLOWED_ORIGIN` on the server.
- **Booking requests** use the same delivery. The email says clearly that the slot is held on the website but **not**
  in the diary, so staff confirm it and add it by hand.
- **Tests:** `node --test server/test/mail.test.js server/test/leads.test.js server/test/leads-cap.test.js`. They use
  a fake SMTP server (including STARTTLS and AUTH, with a throwaway `localhost` certificate in `server/test/fixtures`).
  Nothing has been tried against a real mailbox yet: send a test lead through the real server once `server/.env` is set.

Each lead carries the property, price, CRM, whether it has a 360 tour, consent wording and attribution.
`dataLayer` events are pushed for Google Tag Manager.

## Office phone numbers and callbacks

The six official office numbers (Darlington, Newcastle, Northallerton, Carlisle, Penrith, Kendal) live in `OFFICES`
in `common.js`. That list drives the header **Call us** dialog (tap-to-call plus a callback request, sent as a
`callback` lead) and each property's "nearest office" line. The footers of the six HTML pages repeat the numbers
as plain markup, so update them there too if a number changes. Rightmove tracking numbers are deliberately not used.

## SEO and going live

**What is built in.** Every page has a unique title and description, an absolute canonical URL, Open Graph and
Twitter tags and JSON-LD: `WebSite` on the homepage, a `RealEstateAgent` (serving office name, number and town) plus
`FAQPage` on each town page, `FAQPage` on other pages with FAQs, and `RealEstateListing` on each property page. Office
street addresses, opening hours and ratings are not in the markup because none has been confirmed; add them to the
`RealEstateAgent` block in `tools/build-pages.js` once they are. There is deliberately no `BreadcrumbList`: Google wants
the markup to match a visible breadcrumb, and the pages have none. `404.html` is a branded `noindex` page.

**What needs the Node server** (`server/server.js`). Static hosts such as GitHub Pages serve the pages but not these:

| Feature | Behaviour |
|---|---|
| `robots.txt` | Disallows everything until `ALLOW_INDEXING=1`; then allows the site, blocks `/api/` and names the sitemap |
| `sitemap.xml` | Every page (clean addresses) plus a `/property?id=` URL for each available, under-offer and let-agreed property (sold and let ones are left out and carry `noindex,follow`). Read from the feed, so it stays current |
| Clean addresses | A single-segment address such as `/sell` is served from `sell.html`. `/x.html` returns a 301 to `/x` with the query kept, `/Sell` and `/sell/` go to `/sell`, and a file that does not exist is a real 404 |
| Property page tags | `/property?id=<id>` gets that listing's title, description, canonical URL, share image and `RealEstateListing` data in the HTML itself, so crawlers and link previews see it. An unknown id is a real 404 |
| Old-site redirects (`server/redirects.js`) | 301s from the old PHP site: `property-details.php?id=` to the matching property (or to search if it is gone), `results-gallery.php`, `/buying/`, `/renting/`, town and area paths, `/payment.php` (to the contact page) and `/article/...` (to the most relevant page, as the articles are not migrated). Checked against about 90 real old URLs in `server/test/fixtures/old-urls.txt` |
| Canonical host | With `ALLOW_INDEXING`, requests for any other hostname are 301-redirected to `SITE_URL` (so `mypropertybox.co.uk` goes to `www`). Not applied to `/api/`, `localhost` or IP addresses |
| Speed | gzip or brotli for text (the 485 KB property feed is about 50 KB over the wire), ETags and 304 responses |

**Check before every release:** `node tools/seo-check.js` audits every page (title and description length and
uniqueness, canonical, Open Graph, JSON-LD parses, one `h1`, image `alt` text, broken internal links and assets, links
back to the old domain, orphan pages) and must report 0 problems. Warnings are advisory (mainly images without
`width`/`height`). It also runs as part of `server/test/seo.test.js`.

**Go-live settings.** These are environment variables on the Node host (Render **Environment** tab, or Azure app
settings). None are in the blueprint or the Azure script by default, so every test deployment stays hidden, measures
nothing and sets no cookies.

| Variable | Live value | What it does |
|---|---|---|
| `ALLOW_INDEXING` / `SITE_URL` | `1` / `https://www.mypropertybox.co.uk` | Turns on search indexing, `robots.txt`, the sitemap and the canonical-host redirect |
| `GTM_ID` | `GTM-53J2272` | Loads Google Tag Manager on every page and shows the cookie banner. Unset = no tracking and no banner. Anything that is not a `GTM-XXXX` id is ignored |
| `FEED_SOURCE_URL` | `https://old.mypropertybox.co.uk` | Where the listings feed reads the old website from. Needed after the domain switch, or the feed reads this site and goes blank. The sync refuses to publish if the address is not the old site |
| `FEED_SOURCE_IP` | `91.103.191.151` | Optional. Connects to the old server by IP address while the request, `Host` header and certificate name stay the source's own (so `FEED_SOURCE_URL` can stay `https://www.mypropertybox.co.uk`). A bridge for when the old server has no name of its own. Remove it once listings come from the CRM |

The server prints a warning at start-up when `ALLOW_INDEXING` is on and `GTM_ID` is missing, or the
feed would read the live domain itself. The browser reads these through `/site-config.js`, which the server builds from
the variables (the static copy used by GitHub Pages leaves everything off).

**Google Tag Manager and cookies.** `consent.js` implements Google Consent Mode v2. Before anything loads, analytics
and advertising storage are denied; the container is requested, but Google's tags stay quiet until the visitor accepts.
The banner offers Accept all, Reject all (equal weight) and Choose (analytics and advertising). The choice is kept in
`localStorage` (`mpb-consent`) for twelve months, and a "Cookie settings" link in the footer and on the cookies page
reopens it. Events already in the site's `dataLayer` (`mpb_lead_submit`, `mpb_call_click`, `mpb_search`,
`mpb_viewing_request`, `mpb_enquiry_submit` and others, all prefixed `mpb_`) reach GTM, plus an `mpb_consent` event
when the visitor chooses. Build the GA4 tag and conversions on those in GTM and test them in **Preview mode** before
publishing. Do not load the live container from the test site: it would send test hits to the real GA4 property.
The cookies policy text was rewritten to match this; it needs a legal read before launch.

**Cut-over checklist.** Do these in order:

1. Deploy to the Node host in hidden-preview mode and review it on its own address.
2. Keep the old site reachable on another hostname (for example `old.mypropertybox.co.uk`): the listings feed reads
   from it, so set `FEED_SOURCE_URL` to that address. The old `payment.php` URL now redirects to the contact page.
3. Bind the custom domain and a TLS certificate to the app, and point DNS at it (`www` as a CNAME to the host, and the
   bare domain forwarded to `www`). Lower the DNS TTL a day before.
4. Redeploy with `-Index` (or set `ALLOW_INDEXING=1` and `SITE_URL=https://www.mypropertybox.co.uk` on any other
   Node host). Then check `/robots.txt`, `/sitemap.xml`, a few old URLs from `old-urls.txt` and a property page.
5. In **Google Search Console**, add the domain and submit `https://www.mypropertybox.co.uk/sitemap.xml`. Do the same in
   Bing Webmaster Tools. The domain name is not changing, so no Change of Address is needed.
6. Claim and update the **Google Business Profile** for each of the six offices, using the same name and phone number
   as the town pages and the footer. These drive local map results far more than any on-page change.
7. Watch Search Console's Pages and Crawl errors reports for a few weeks and add a redirect for any old URL that shows
   as a 404.

**Not done, by choice.** The ~45 old news articles are not migrated (they redirect to the nearest page); migrating them
would need the article text. Hotlinked Unsplash images and Google Fonts are still third-party (self-hosting them would
help speed and privacy). There is no `hreflang` (single-language site).

## Before going live

- **Switch lead delivery on.** The test deployment runs with `DIARY_MODE=demo`, which logs leads but never emails them.
  For real leads: remove `DIARY_MODE` (on Azure deploy with `-DiaryMode live`, on Render delete the variable), set the
  `SMTP_*`, `MAIL_FROM` and
  `LEAD_EMAIL_*` settings, then submit a test lead and check it arrives. Without them the server prints a warning at
  startup and leads only go to the private log.
- **Confirm the facts.** The homepage and landing pages say "seven offices" and list Cockermouth (confirmed as
  correct by the business), but only six offices have a confirmed phone number (the footer and call dialog show those
  six). The stats strips show "15+ years", "Over £300m" and "30s" valuation, as supplied by the business. The legal
  entity wording (My Property Box Ltd, MPB
  North West Ltd, Acorn) needs checking. Nothing here invents opening hours, fees, reviews or named staff.
- **Office assignments for town pages** are an inference (for example Durham, Hartlepool, Middlesbrough and Stockton
  to Darlington, Sunderland, Gateshead and South Shields to Newcastle, Cockermouth to Carlisle). Correct them in
  `tools/build-pages.js`.
- **Landlord service tiers** on `landlords.html` are a draft with no prices. Confirm what each tier includes.
- **Fees PDF (Lettings Terms of Business)**: a quiet "To view our fees, please click here" link sits at the end of the
  note under the three service tiers on `landlords.html`. It is not in the menu, footer or sitemap, and the file is
  served with `X-Robots-Tag: noindex, nofollow` so search engines leave it out. It is not in `robots.txt` either, as
  that would advertise it. To publish a new version, replace `assets/legal/lettings-terms-of-business.pdf` (keep the
  same file name so the link keeps working), commit, push and Sync. The file is not cached, so the new copy shows at once.
- **Compliance check and HMO/student guidance** is general England-based guidance marked "not legal advice". Have it
  reviewed.
- **Legal pages are copies of the old site's documents, not legal advice.** Have them reviewed before launch:
  - Privacy: the page summarises the policy (last updated August 2024) and links the full PDF, which is hosted in
    `assets/legal/`. Supply the Word version if you want a full HTML page.
  - Cookies: the wording is outdated (it cites the Data Protection Act 1998, Flash, Olark and HitsLink) and the site
    has no cookie consent banner. Rewrite it and add a banner.
  - Terms: the old page headed one section "Winch & Co Holdings Ltd details", which looks like a template error. It
    now reads "My Property Box Ltd details". Clause 22 ends "exclusive jurisdiction of the English and Welsh", which
    looks truncated (probably missing "courts"). It is kept verbatim until confirmed.
  - Careers: says there are no vacancies. Add roles when there are some.
- **Still on the old site:** the instant valuation tool (it sends `X-Frame-Options: SAMEORIGIN`, so it cannot be
  embedded; the hero form is the on-site replacement). Move it before the old domain is switched off. There is no
  online payments page on the new site by choice.
- Switch off the hidden preview by following "SEO and going live" above (`-Index`, domain, redirects, Search Console).

- Set `LEAD.endpoint`. Alerts also need a back end (or CRM automation) to send the emails.
- Rotate any CRM password that has been shared in chat or email, and use dedicated API or service accounts.
- Get Veco API credentials (and Jupix / MRI / Cumbria diary access) so live viewing times replace the demo data.
- Have the consent and privacy wording reviewed.
- Map tiles use public OpenStreetMap, which is fine for launch-level traffic. For heavy use switch `MPB.TILES`
  in `listing.js` to a keyed provider (MapTiler, Stadia, Mapbox).
- Pages are rendered in the browser. For SEO and social link previews, render the property pages server-side
  (or pre-generate them from `data/p/*.json`).
- Photos are hot-linked from the CRM image hosts.
- `vendor/leaflet` holds Leaflet and Leaflet.markercluster (licences included).
