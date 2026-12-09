# Go-live run sheet: mypropertybox.co.uk on Azure App Service

> **Moving the domain to 123-reg?** Read [`DOMAIN-TRANSFER-AND-DNS.md`](DOMAIN-TRANSFER-AND-DNS.md) first. It has the email to
> send to Ina4, the full list of 123-reg DNS records (email included) and the safe order of play. Check any DNS with
> `deploy/check-dns.ps1`. Sections 3 and 4 below describe the same changes for the case where DNS stays at Ina4.

Written for the 40-minute window. The CLI route (`az login`) is blocked by a Conditional Access policy (error 53003), so the
site was deployed through the **Azure portal using `deploy/azuredeploy.json`** instead. Steps 1 to 2 are therefore done
(see "Current state"); steps 3 to 7 remain. The CLI commands below are kept for reference, with the portal equivalent
beside each.

## Current state (deployed, hidden, not yet public)

| Item | Value |
|---|---|
| Subscription | My Property Box (`c44e1216-f150-4ed3-8627-8b7c4388745d`) |
| Resource group | `rg-mpb-website` (UK South) |
| App Service plan | `asp-mpb-website` (Linux, Basic B1, roughly £10 a month) |
| Web app | `mpb-website` at `https://mpb-website.azurewebsites.net` |
| Code source | External Git: `github.com/amalloympb/mpb-website-preview`, branch `main`, manual sync |
| Domain verification ID | `91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53` |
| Visibility | Hidden: `X-Robots-Tag: noindex`, `robots.txt` = `Disallow: /`. DNS untouched |
| Not yet set | SMTP and office emails, `SITE_URL`, `ALLOW_INDEXING`, `GTM_ID`, `FEED_SOURCE_URL`, `PAYMENT_URL` |

Verified on the Azure address: `/api/health` returns `{"ok":true,"mode":"live"}`, home, areas, town, contact, vendors and
property pages return 200, the sitemap lists 684 URLs, HTTP redirects to HTTPS, and `server/`, `deploy/` and `.env` return 404.

To redeploy after changing the code: push to `main`, then in the portal open the web app, then Deployment Center, then
**Sync**. A first start can take a few minutes: expect a 503 for the first 2 to 5 minutes after any deploy or restart.

## 0. Before you start: five things that can stop you

| Need | Why | If missing |
|---|---|---|
| Azure portal access with rights to create resources (done) | `az login` is refused by Conditional Access (53003), so the CLI is unusable from the build PC | Portal works. To enable the CLI, a tenant admin must exempt the Azure CLI app or make the PC compliant |
| Access to the DNS (Ina4 holds it today; moving to 123-reg) | Cut-over is a DNS change. A registration transfer does not move DNS, and the nameservers must not change until the full zone, email included, exists at 123-reg | Follow `DOMAIN-TRANSFER-AND-DNS.md`. Or ask Ina4 to make the two cut-over changes for you |
| The old site reachable at `old.mypropertybox.co.uk` | After cut-over the new site's feed reads listings from the old site, and `payment.php` lives there | Ask the old host to add `old.mypropertybox.co.uk` as an alias of the current site, and set it `noindex`. Listings then stop refreshing but the last copy stays |
| Microsoft 365 mailbox that can send (SMTP) | Without it enquiries are only saved to a private log, not emailed | Enable "Authenticated SMTP" on the mailbox (often off by default) |
| Handepay hosted payment page URL | "Pay by card" otherwise points at the old site's `payment.php` | Leave `PAYMENT_URL` unset and keep the old site up at `old.` |

## 1. Package and deploy hidden (DONE via the portal)

Portal route used: Azure portal, then "Deploy a custom template", then load `deploy/azuredeploy.json`, resource group
`rg-mpb-website`, region UK South. Re-running it against the same resource group is safe (idempotent).

CLI route (reference only, blocked while Conditional Access applies). The package is `mpb-website-site.zip` (2.4 MB, 812 files). To rebuild it from the latest code and listings:

```powershell
git pull
./deploy/azure-deploy.ps1 -AppName mpb-website -PackageOnly
```

Deploy in **live diary mode** and hidden from search engines:

```powershell
az login
./deploy/azure-deploy.ps1 -AppName mpb-website -Sku B1 -DiaryMode live
```

- `-Sku B1` is needed: custom domains and the free HTTPS certificate do not work on the Free (F1) tier. Roughly £10 to
  £15 a month (check the Azure pricing page). The script shows the subscription and asks before creating anything.
- **Never go live with `-DiaryMode demo` (the default).** Demo mode logs enquiries privately and never emails them, so
  real leads would be lost, and viewing slots are sample data.
- Without Veco credentials, property pages show the plain "request a viewing" form rather than the time picker. That is
  safe: those enquiries are emailed like any other.

### Optional: put requests into Veco (contacts, leads, appraisal diary entries)

Off by default and safe to skip for go-live: without it, every request is still emailed to the office. To switch it on you need, from Veco, an API client (client id and secret) for MPB's tenant, then:

1. Add `VECO_CLIENT_ID` and `VECO_CLIENT_SECRET` as app settings, then run `node server/veco-check.js` (or ask me) to list the Veco office ids.
2. Add `VECO_OFFICE_DARLINGTON`, `_NEWCASTLE`, `_NORTHALLERTON`, `_CARLISLE`, `_PENRITH`, `_KENDAL`, plus `VECO_APPRAISER_DEFAULT` (the staff user who should own appraisal diary entries).
3. Test with ONE request in your own name first. Veco has no delete, so everything written stays. Check the contact, lead, opportunity and (for a valuation with a preferred day) the Pending diary entry. Confirm no email went to the test customer.
4. What it does: every viewing, valuation, callback and enquiry becomes a Veco contact with address plus a lead; viewings and valuations add a sales or lettings opportunity; **only valuations get a Pending diary entry**, at the office for that area, on the day the visitor asked for. The office is told in its email whether Veco was updated, and it is never blocked by a Veco outage.
5. To pause it: set `VECO_CRM=off`.

Add the email settings (use a mailbox for `SMTP_USER`; keep the password out of chat and code).
**Portal:** `mpb-website`, then Settings, then Environment variables, then add each name below, then Apply (the app restarts).
CLI equivalent:

```powershell
az webapp config appsettings set -n mpb-website -g rg-mpb-preview --settings `
  SMTP_HOST=smtp.office365.com SMTP_PORT=587 SMTP_USER=<mailbox> SMTP_PASS=<password> `
  MAIL_FROM="My Property Box website <website@mypropertybox.co.uk>" LEAD_EMAIL_TO=<default inbox> `
  LEAD_EMAIL_DARLINGTON=<..> LEAD_EMAIL_NEWCASTLE=<..> LEAD_EMAIL_NORTHALLERTON=<..> `
  LEAD_EMAIL_CARLISLE=<..> LEAD_EMAIL_PENRITH=<..> LEAD_EMAIL_KENDAL=<..>
```

## 2. Test on the Azure address (5 min)

Open `https://mpb-website.azurewebsites.net` (it is hidden from search engines and sends no analytics).

- Submit a real test valuation request: it must arrive in the right inbox. If not: `az webapp log tail -n mpb-website -g rg-mpb-preview`.
- Open a property, press **Print brochure**, pick A4, check the preview. Try the postcode picker on the free valuation.
- `/api/health` should say `"mode":"live"`.

## 3. Prepare the domain without downtime (5 min)

Lower the TTL on the current `www` and apex records to 300 seconds now (the old TTL must expire before this helps).
Write down every current value, in case you need to roll back.

**Portal:** `mpb-website`, then Settings, then Custom domains. The verification ID and the app's inbound IP address are
shown there. Click Add custom domain, choose "All other domain services", enter `www.mypropertybox.co.uk`, then repeat for
`mypropertybox.co.uk`. Validation only passes once the TXT records exist. CLI equivalent:

```powershell
az webapp show -n mpb-website -g rg-mpb-preview --query customDomainVerificationId -o tsv
az webapp config hostname get-external-ip -n mpb-website -g rg-mpb-preview
```

Add only these **new TXT records** at the current DNS host (Ina4, or 123-reg once the zone has moved; they change nothing for visitors), then bind the names to the app. The portal shows two inbound IPs (`20.90.133.0` and `20.90.133.10`); both serve the site, use the first for the apex A record:

| Type | Name | Value |
|---|---|---|
| TXT | `asuid.www` | the verification ID |
| TXT | `asuid` | the verification ID |

```powershell
az webapp config hostname add --webapp-name mpb-website -g rg-mpb-preview --hostname www.mypropertybox.co.uk
az webapp config hostname add --webapp-name mpb-website -g rg-mpb-preview --hostname mypropertybox.co.uk
```

Both names must be bound: the app redirects the bare domain and any other hostname to `www`.

## 4. Cut-over: change two DNS records (about 5 min, then propagation)

| Type | Name | Change to |
|---|---|---|
| CNAME | `www` | `mpb-website.azurewebsites.net` |
| A | `@` (apex) | the IP from `get-external-ip` |

**Do not touch** MX, SPF (the TXT starting `v=spf1`), DKIM (`selector1/selector2._domainkey`), `autodiscover` or any other
record. Email for the domain runs on those and the same zone. An A record change at the apex does not affect mail.

Wait until `nslookup www.mypropertybox.co.uk` returns the Azure name (propagation is limited by the old TTL), then add
the free HTTPS certificate. It can only be issued once DNS points at Azure, so expect a few minutes of browser
certificate warnings between the DNS change and the binding. Do this at a quiet time.

**Portal:** `mpb-website`, then Settings, then Certificates, then Managed certificates, then Add, pick each domain, then
Custom domains, then Add binding (SNI SSL) for each. CLI equivalent:

```powershell
az webapp config ssl create -g rg-mpb-preview -n mpb-website --hostname www.mypropertybox.co.uk
az webapp config ssl bind -g rg-mpb-preview -n mpb-website --certificate-thumbprint <thumbprint from the line above> --ssl-type SNI
```

Repeat both commands with `--hostname mypropertybox.co.uk` for the bare domain.

## 5. Switch the site to live mode (3 min)

**Portal:** `mpb-website`, then Settings, then Environment variables, then add or edit these app settings, then Apply:
`ALLOW_INDEXING=1`, `SITE_URL=https://www.mypropertybox.co.uk`, `GTM_ID=GTM-53J2272`,
`FEED_SOURCE_URL=https://old.mypropertybox.co.uk`, and `PAYMENT_URL` if you have it. Leave the existing settings alone.

CLI equivalent: re-run the script with the full go-live state (the script removes any setting you leave out, so give it all of them):

```powershell
./deploy/azure-deploy.ps1 -AppName mpb-website -Sku B1 -DiaryMode live -Index `
  -SiteUrl https://www.mypropertybox.co.uk -GtmId GTM-53J2272 `
  -FeedSourceUrl https://old.mypropertybox.co.uk -PaymentUrl <Handepay page, https only>
```

Omit `-PaymentUrl` if you do not have it yet. Do this **after** DNS points at Azure: with `-Index` on, the `azurewebsites.net`
address redirects to `www`, which would still be the old site before cut-over. Your email settings are not touched by the
re-run.

| Setting | What it does |
|---|---|
| `ALLOW_INDEXING=1`, `SITE_URL` | Lets Google in, serves `robots.txt` and `sitemap.xml`, and 301s other hostnames to `www` |
| `GTM_ID=GTM-53J2272` | Loads Tag Manager and the cookie banner (Consent Mode v2). Never set on a test site: test visits would hit the real GA4 |
| `FEED_SOURCE_URL` | Where listings are refreshed from. Without it the site reads itself after cut-over. It refuses to publish if the source is not the old site, so the previous listings stay |
| `PAYMENT_URL` | Hosted card-payment page. Unset = old site's `payment.php` |

## 6. Smoke test (5 min)

- `https://mypropertybox.co.uk` redirects to `https://www.mypropertybox.co.uk` (padlock on both).
- `/robots.txt` allows the site and names the sitemap. `/sitemap.xml` lists pages and properties.
- A handful of old addresses redirect (301) to the right page: `server/test/fixtures/old-urls.txt` has about 90 real ones.
- A property page: view source and check its own title, canonical and `RealEstateListing` data.
- Send one more test enquiry. Check email still works from a normal mailbox (it should be untouched).
- Cookie banner shows on a fresh private window. Pay by card goes to the right place.

## 7. SEO: the first week

- **Search Console:** add `mypropertybox.co.uk` as a Domain property (verified by a TXT record, which can sit next to the
  others) and submit `https://www.mypropertybox.co.uk/sitemap.xml`. Do the same in Bing Webmaster Tools.
- **Google Business Profile:** for each office, set the website to `https://www.mypropertybox.co.uk` and keep name and phone
  identical to the site footer and town pages.
- **GA4:** in Tag Manager build the GA4 and conversion tags on the `mpb_*` events and check them in **Preview mode** before
  publishing.
- **Old site:** keep it running at `old.` but make sure it is `noindex` (or password protected), or Google will see two
  copies of the same content.
- **Watch** Search Console's Pages and Crawl errors reports for a few weeks and add a redirect for any old URL that 404s.

**What to expect.** The domain is not changing, so no Change of Address is needed and the old PHP addresses 301 to their new
equivalents. A temporary wobble in rankings after any re-platform is normal. The roughly 45 old news articles are not
migrated (they redirect to the nearest page), so a little long-tail traffic from them will fall away. The cookies policy
and legal pages are copies of the old documents and need a legal read.

## Rollback

Put the `www` and apex records back to A `91.103.191.151` (the old site), or to the values you wrote down in step 3. The old
site is untouched throughout, so this fully restores it. If the nameservers had already moved to 123-reg, change them back to
`ns.mainnameserver.com` and `ns2.mainnameserver.com` only while Ina4 still hosts the old zone. Check with
`deploy/check-dns.ps1`. Leave the Azure app running; remove everything later with `az group delete --name rg-mpb-preview`.

## Running costs and housekeeping

- Leads are also saved on the app's storage (`/home/mpb-data`, survives redeploys); the app refreshes listings itself every 30 minutes.
- Re-running the script is safe: it redeploys the zip and keeps `/home/mpb-data`.
- Still outstanding in the content: Handepay link, Veco credentials, team photos and Ben's bio, the Unsplash stand-in images, and the "seven offices" wording (six have confirmed phone numbers).
