# Go-live run sheet: mypropertybox.co.uk on Azure App Service

Written for the 40-minute window. Nothing here has been run against a real Azure subscription (sign-in was blocked on the
build machine), so treat the first deploy as the test. Replace `mpb-website` with your app name (must be globally unique).

## 0. Before you start: five things that can stop you

| Need | Why | If missing |
|---|---|---|
| Azure sign-in with rights to create resources (Contributor on a subscription) | `az login` was earlier refused with "you don't have permission" | Ask the Azure admin for Contributor on a subscription or an existing resource group. Use `-ResourceGroup` for an existing one |
| Access to the DNS (Ina4 holds it) | Cut-over is a DNS change | Do steps 1 to 4 now and cut over when access arrives |
| The old site reachable at `old.mypropertybox.co.uk` | After cut-over the new site's feed reads listings from the old site, and `payment.php` lives there | Ask the old host to add `old.mypropertybox.co.uk` as an alias of the current site, and set it `noindex`. Listings then stop refreshing but the last copy stays |
| Microsoft 365 mailbox that can send (SMTP) | Without it enquiries are only saved to a private log, not emailed | Enable "Authenticated SMTP" on the mailbox (often off by default) |
| Handepay hosted payment page URL | "Pay by card" otherwise points at the old site's `payment.php` | Leave `PAYMENT_URL` unset and keep the old site up at `old.` |

## 1. Package and deploy hidden (about 10 min)

The package is `mpb-website-site.zip` (2.4 MB, 812 files). To rebuild it from the latest code and listings:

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

Add the email settings (use a mailbox for `SMTP_USER`; keep the password out of chat and code):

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

Get the values:

```powershell
az webapp show -n mpb-website -g rg-mpb-preview --query customDomainVerificationId -o tsv
az webapp config hostname get-external-ip -n mpb-website -g rg-mpb-preview
```

Add only these **new TXT records** at Ina4 (they change nothing for visitors), then bind the names to the app:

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

```powershell
az webapp config ssl create -g rg-mpb-preview -n mpb-website --hostname www.mypropertybox.co.uk
az webapp config ssl bind -g rg-mpb-preview -n mpb-website --certificate-thumbprint <thumbprint from the line above> --ssl-type SNI
```

Repeat both commands with `--hostname mypropertybox.co.uk` for the bare domain.

## 5. Switch the site to live mode (3 min)

Re-run the script with the full go-live state (the script removes any setting you leave out, so give it all of them):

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

Put the `www` CNAME and apex A record back to the values you wrote down in step 3. The old site is untouched throughout, so
this fully restores it. Leave the Azure app running; remove everything later with `az group delete --name rg-mpb-preview`.

## Running costs and housekeeping

- Leads are also saved on the app's storage (`/home/mpb-data`, survives redeploys); the app refreshes listings itself every 30 minutes.
- Re-running the script is safe: it redeploys the zip and keeps `/home/mpb-data`.
- Still outstanding in the content: Handepay link, Veco credentials, team photos and Ben's bio, the Unsplash stand-in images, and the "seven offices" wording (six have confirmed phone numbers).
