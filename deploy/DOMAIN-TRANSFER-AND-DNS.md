# Domain transfer to 123-reg, and the DNS records to enter there

Written 9 Dec 2026 for `mypropertybox.co.uk`. Everything below was read live from the real DNS, not guessed.

## What I found

| Item | Finding |
|---|---|
| Registrar (holds the registration) | **Ina4 Media Ltd**, Nominet tag `INA4MEDIA`. Registered 11 Jul 2012, expires 11 Jul 2027 |
| DNS host (holds the records) | **Ina4**: `ns.mainnameserver.com` and `ns2.mainnameserver.com` |
| Current website | Ina4 server `web158.ina4.com`, `91.103.191.151` |
| Email | **Microsoft 365** (MX to `mail.protection.outlook.com`), plus SendGrid for sending |
| DNSSEC | Not enabled, so there is nothing to carry across |
| New website | Azure `mpb-website.azurewebsites.net`, inbound IPs `20.90.133.0` and `20.90.133.10` (both serve the site) |

**The one thing to understand.** Two separate things are moving and they move separately:

1. **The registration** moves when Ina4 changes the Nominet "IPS tag" to `123-REG`. This does **not** move the DNS records.
2. **The DNS** (which controls the website *and your email*) stays on Ina4's nameservers until you change the nameservers at 123-reg. If you switch nameservers before the records exist at 123-reg, **email stops arriving**.

So the order is always: records first, check them, then switch nameservers.

---

## Part 1. Email to send to Ina4 (copy, paste, send today)

A ready-to-send Word version of this email, with a checklist and the record list, is in
[`Ina4-domain-release-request.docx`](Ina4-domain-release-request.docx). Fill in the yellow blanks (name, job title, phone).

**To:** Ina4 support (the address you normally use)
**Subject:** Domain release request for mypropertybox.co.uk (IPS tag to 123-REG), please action today

Hi Ina4 team,

We are moving our website to a new platform and consolidating our domain registration at 123-reg. Please could you do the following for **mypropertybox.co.uk** today if at all possible, and reply to confirm each point.

**1. Release the domain to 123-reg.** Please change the Nominet IPS tag from INA4MEDIA to **123-REG** (no authorisation code is needed for a .co.uk). Please confirm by email as soon as it is done, and tell us in advance if there is any release or admin charge. Please also let me know if there are any other domains on our account.

**2. Please do not remove anything when the tag changes.** Leave our DNS zone (ns.mainnameserver.com and ns2.mainnameserver.com), the current website and all existing records untouched and live until we confirm in writing that we have moved the DNS ourselves. Our email runs on Microsoft 365 through records in that zone, so removing it would stop our email.

**3. Send us a full export of the DNS zone** (every record, with TTLs, as text or BIND format) before the tag change. We have read the public records ourselves but want your export as the final check. In particular please tell us about:
- any SendGrid link-branding records (we can see the s1/s2 DKIM CNAMEs, `u2309105.wl106.sendgrid.net`),
- any SRV, CAA or wildcard records, and any other subdomains,
- anything else that relies on the zone or on the addresses in our SPF record (82.148.254.158 and 37.244.88.0/24).

**4. Keep the current website running** for the time being, and please add **old.mypropertybox.co.uk** as an alias (host header) of the current site on web158 (91.103.191.151), sending `X-Robots-Tag: noindex`. Our new site reads property listings from the old one for a short period, and the card-payment page (`payment.php`) still lives there. We will create the DNS record for `old` ourselves. Please tell me when the alias is ready.

**5. Only if the tag change will take more than a couple of hours,** so that we can go live before the transfer completes: please add these two TXT records to the current zone now (they change nothing for visitors):

| Type | Name | Value |
|---|---|---|
| TXT | asuid.mypropertybox.co.uk | 91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53 |
| TXT | asuid.www.mypropertybox.co.uk | 91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53 |

Then reply to say they are in, and wait for my go-ahead before making any further change.

Thank you. This is time-sensitive, so a reply today would be much appreciated.

Kind regards,
Adam
My Property Box
adam@mypropertybox.co.uk

---

## Part 2. Start the transfer at 123-reg (do this in parallel, ~10 minutes)

1. Sign in (or create an account) at 123-reg.co.uk.
2. Open the **Domain Transfer** page, search `mypropertybox.co.uk`, and complete checkout. (Domain Protection is optional.)
3. Control Panel, **Manage All** next to Domains, then **Transfers** to watch the status.
4. Once Ina4 changes the tag to `123-REG`, the domain drops into your 123-reg account automatically. Nothing else to enter.

The price and any extra renewal term are shown at checkout.

---

## Part 3. The records to put in 123-reg

In 123-reg: **Manage** next to the domain, then **DNS**, then **Add New Record**. Hostname is just the label (`www`, `autodiscover`, ...) and `@` means the bare domain. If the form insists, put a full stop on the end of CNAME and MX targets (e.g. `autodiscover.outlook.com.`). TTL: leave Default, except choose the lowest (300) for the two records marked **flip**.

> **123-reg's own nameservers** look like `nsXX.domaincontrol.com` (XX is a number 123-reg assigns). Do not use `ns.123-reg.co.uk`: it is the legacy set and holds nothing for this domain. Read the real names in 123-reg under **Manage, DNS, Nameservers** after choosing **123 Reg Nameservers**.
>
> 123-reg's help says records only take effect once the domain uses 123-reg's nameservers, and the DNS tab may refuse edits until then. Check whether **Add New Record** works while the nameservers still point at Ina4. If it does, enter everything first and switch afterwards. If not, switch the nameservers first and then enter the whole list in one sitting, **mail records first** (rows 1 and 2, then 6 to 13), in the evening. Mail that arrives in the gap is retried by the sender, but do it quickly.
>
> A printable step-by-step version of this part is in `123-reg-DNS-setup-sheet.docx`.

### 3a. Email and everything else that must NOT change (copy exactly)

| # | Type | Hostname | Value | Priority |
|---|---|---|---|---|
| 1 | MX | `@` | `mypropertybox-co-uk.mail.protection.outlook.com` | 10 |
| 2 | TXT | `@` | `v=spf1 ip4:82.148.254.158 ip4:37.244.88.0/24 include:spf.protection.outlook.com include:sendgrid.net -all` | |
| 3 | TXT | `@` | `MS=ms99992238` | |
| 4 | TXT | `@` | `MS=D4794902AF88D71E94EAEA2046C9CF50B5A1B0C8` | |
| 5 | TXT | `@` | `apple-domain-verification=wiYtmCuQQvawl22K` | |
| 6 | CNAME | `autodiscover` | `autodiscover.outlook.com` | |
| 7 | CNAME | `selector1._domainkey` | `selector1-mypropertybox-co-uk._domainkey.mypropertyboxonline.w-v1.dkim.mail.microsoft` | |
| 8 | CNAME | `selector2._domainkey` | `selector2-mypropertybox-co-uk._domainkey.mypropertyboxonline.w-v1.dkim.mail.microsoft` | |
| 9 | CNAME | `enterpriseregistration` | `enterpriseregistration.windows.net` | |
| 10 | CNAME | `enterpriseenrollment` | `enterpriseenrollment-s.manage.microsoft.com` | |
| 11 | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@aspire.uriports.com; ruf=mailto:dmarc@aspire.uriports.com; fo=1:d:s;` | |
| 12 | CNAME | `s1._domainkey` | `s1.domainkey.u2309105.wl106.sendgrid.net` | |
| 13 | CNAME | `s2._domainkey` | `s2.domainkey.u2309105.wl106.sendgrid.net` | |
| 14 | TXT | `default._domainkey` | `v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsgS4FeYCNi5jOO6oUGV9E1D8r7Lxu9KOWmf8pgJjooxLDLRPcPGTjOg1VjiHU4/hRm6yVxnxntsEZnUUOOrvNTRnYNbo7Zj0MyjBrwXqN1f8lo+hBb8BfUIM9xCMv8W7jGVAm0kEl7mCGN6GXegn7u2Ij/+w0DE7Q9CSvV9JTv7ytl/OEuN7bfERZO7FN0x0XYFX3sTpDJbr8hH0JCdpOwF0gIa5P+MPHP/xJLmMCQZM+4nKljpvZF8Tk5pjyLAYyAXqdIiVNz4UHFB6CaPEjhJ8cGMVxMqcH21NITq4FkXaFCSduQ4AFSr4TfThxWc1MLmRxdf+0/afvKOIrnDezwIDAQAB;` | |
| 15 | TXT | `google._domainkey` | `v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqpQhs5aoyggHEy3lLDG3VOAijwjnRINghoYzJDGLRtVby1JK+NZ7wq7ZtXNU/V4oTjlZBee9kmkIxKoveQJrXvUoMLQ/HYwu82xxEWCPch1waoUHH5p9SlJWHmgyhKP2+3FQS0G9Y+U+83OD2/xcCiCNPYKVlDZQpLQ/f7JZI5U5YfN1ijd6FDB1mqyHT7dVOiXbzVt5Mo2OWWJ1u1sXIuvuel1Xhk6gZ27mYbB0Ad+v8EBq70cwNTA8rnKbsWZXSFc1FXZ1yMXNc7IROtO5nsnDz28MTPlQAVACB7BOncYAurvYP+cL/8QAFEsodqLgBP2zr/ptNpKbM/Ja2+qv8QIDAQAB;` | |
| 16 | A | `mail` | `91.103.191.151` | |

Notes on 3a:
- Rows 14 and 15 are 2048-bit keys (about 400 characters). Paste each as **one** string with no spaces added. If the form rejects the length, ask 123-reg support to add it as a long TXT, or skip row 15: `google._domainkey` looks like a leftover from a Google service, since there is no Google MX. Rows 7 and 8 are the Microsoft 365 DKIM records that matter.
- Row 16: `mail.` currently points at the old server. Keep it as an A record (not an alias of the bare domain) so it does not follow the bare domain to Azure. Microsoft 365 does not use it.
- Delete nothing at Ina4 until the migration is finished.

### 3b. New records for the website

| # | Type | Hostname | Value | When |
|---|---|---|---|---|
| 17 | TXT | `asuid` | `91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53` | Now. Lets Azure prove you own the domain |
| 18 | TXT | `asuid.www` | `91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53` | Now |
| 19 | A | `old` | `91.103.191.151` | Now. Keeps the old site reachable at `old.mypropertybox.co.uk` |
| 20 | A | `@` | `91.103.191.151` | Now (mirrors today). **Flip** to `20.90.133.0` at go-live |
| 21 | A | `www` | `91.103.191.151` | Now (mirrors today). **Flip**: delete this A record and add CNAME `www` to `mpb-website.azurewebsites.net` at go-live |

If you used the fast path in Part 1 (Ina4 already pointed the website at Azure), enter rows 20 and 21 straight away with their final go-live values, and use `-Phase golive` when you check.

---

## Part 4. Order of play

| Step | Who | What |
|---|---|---|
| 1 | You | Send the Part 1 email. Start the Part 2 transfer |
| 2 | You | Azure: click **Sync** in Deployment Center (so the Azure copy has the latest code) and add the SMTP settings (see the end of this page) |
| 3 | Ina4 | Changes the tag. 123-reg then shows the domain in your account |
| 4 | You | Enter rows 1 to 21 at 123-reg (Part 3) |
| 5 | You | Check the new zone **before it is live** (only possible if 123-reg let you enter records first, otherwise do this right after step 6): `./deploy/check-dns.ps1 -Server nsXX.domaincontrol.com -Phase mirror`, using the real name from 123-reg. It must report every check passed |
| 6 | You | In the evening, switch nameservers to the 123-reg defaults (**DNS, Nameservers, Change Nameservers, 123 Reg Nameservers**). 123-reg then shows the two `nsXX.domaincontrol.com` names. Both zones are identical, so nobody notices |
| 7 | You | Confirm the switch with `nslookup -type=NS mypropertybox.co.uk 8.8.8.8` (should list 123-reg), then send a test email in and out of a mailbox. Nominet updates quickly but caches can take up to 48 hours |
| 8 | You | Azure, Settings, Custom domains: add `www.mypropertybox.co.uk` and `mypropertybox.co.uk` (validated by the `asuid` records) |
| 9 | You | **Go live:** flip rows 20 and 21 (Part 3b) |
| 10 | You | Azure: add the free managed certificate for each name and bind it, then set `ALLOW_INDEXING=1` and the other live settings. Follow sections 4 to 6 of `GO-LIVE-RUNSHEET.md` |
| 11 | You | `./deploy/check-dns.ps1 -Phase golive` |

Leave the Ina4 zone and old site alone for at least a week.

---

## Part 5. Implications and risks

- **Email is the real risk.** Every record in 3a exists because mail, Outlook auto-setup, DKIM signing or sender checks use it. The check script compares them one by one against the live Ina4 zone (all 16 pass today), which is why we copy the zone, check it, and only then move.
- **Ina4 may close things on release.** Some registrars drop DNS or hosting when the tag leaves. Point 2 of the email asks them not to. If they say they will, ask for a date and switch nameservers before it.
- **The old site is still needed** at `old.` for the listing feed and `payment.php`, so Ina4 hosting cannot be cancelled yet.
- **SEO.** Changing registrar changes nothing for search. The domain, its age and the old-URL redirects stay as they are. What can wobble is the go-live itself, covered in section 7 of the run sheet. In particular keep `old.` set to noindex.
- **Certificate gap.** Azure can only issue the free certificate once `www` and the bare domain point at Azure, so expect a few minutes of certificate warnings after the flip. Do the flip at a quiet time.
- **Rollback.**
  - Before step 6: nothing has changed for anyone.
  - After step 6: change the nameservers back to `ns.mainnameserver.com` and `ns2.mainnameserver.com` (this needs the Ina4 zone to still exist).
  - After step 9: set `@` and `www` back to A `91.103.191.151` at 123-reg. The old site is untouched throughout.
- **Where the record list came from.** It was queried live from Ina4's nameserver, plus a sweep of common names. Ina4's export (email point 3) is the final authority: if it shows anything not in Part 3, add it before step 6.

## What still needs doing in Azure before real traffic

1. **Sync** in Deployment Center, so Azure runs the latest code (the Azure copy is currently older: it does not yet have the new "Preferred day" fields or the Veco adapter).
2. **SMTP settings** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `LEAD_EMAIL_TO` and the six `LEAD_EMAIL_<OFFICE>` addresses), with "Authenticated SMTP" turned on for the mailbox. Without them enquiries are only saved to a private log, **not emailed**. Enter the password in the portal yourself and keep it out of chat.
3. Veco credentials (optional) and the Handepay `PAYMENT_URL` (optional): see the run sheet.
