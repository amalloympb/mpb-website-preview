<#
.SYNOPSIS
  Checks that a DNS server holds every record mypropertybox.co.uk needs (website, Microsoft 365 email, SendGrid, Azure).

.DESCRIPTION
  Run it against the new 123-reg nameservers BEFORE you change the nameservers, and again against the public internet after.
  Read-only: it only asks DNS questions.

  -Phase mirror : www and the bare domain still point at the OLD site (91.103.191.151). Use for the nameserver switch.
  -Phase golive : www and the bare domain point at Azure. Use after the cut-over.

.EXAMPLE
  ./check-dns.ps1 -Server ns.mainnameserver.com -Phase mirror   # today's zone at Ina4 (asuid and old will FAIL: they are new)
  ./check-dns.ps1 -Server nsXX.domaincontrol.com -Phase mirror  # 123-reg's own servers (read the real names from 123-reg: Manage > DNS > Nameservers)
  ./check-dns.ps1 -Phase golive                                 # the public internet (8.8.8.8) after cut-over
#>
param(
    [string]$Server = '8.8.8.8',
    [ValidateSet('mirror', 'golive')][string]$Phase = 'mirror'
)

$d = 'mypropertybox.co.uk'
$oldIp = '91.103.191.151'
$azureIps = @('20.90.133.0', '20.90.133.10')
$verify = '91B7ED1102ED9281F18880C8E14E7D5B8F254703810E3F2FDC3F0C92D7F1ED53'

$dkimDefault = 'v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsgS4FeYCNi5jOO6oUGV9E1D8r7Lxu9KOWmf8pgJjooxLDLRPcPGTjOg1VjiHU4/hRm6yVxnxntsEZnUUOOrvNTRnYNbo7Zj0MyjBrwXqN1f8lo+hBb8BfUIM9xCMv8W7jGVAm0kEl7mCGN6GXegn7u2Ij/+w0DE7Q9CSvV9JTv7ytl/OEuN7bfERZO7FN0x0XYFX3sTpDJbr8hH0JCdpOwF0gIa5P+MPHP/xJLmMCQZM+4nKljpvZF8Tk5pjyLAYyAXqdIiVNz4UHFB6CaPEjhJ8cGMVxMqcH21NITq4FkXaFCSduQ4AFSr4TfThxWc1MLmRxdf+0/afvKOIrnDezwIDAQAB;'
$dkimGoogle = 'v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqpQhs5aoyggHEy3lLDG3VOAijwjnRINghoYzJDGLRtVby1JK+NZ7wq7ZtXNU/V4oTjlZBee9kmkIxKoveQJrXvUoMLQ/HYwu82xxEWCPch1waoUHH5p9SlJWHmgyhKP2+3FQS0G9Y+U+83OD2/xcCiCNPYKVlDZQpLQ/f7JZI5U5YfN1ijd6FDB1mqyHT7dVOiXbzVt5Mo2OWWJ1u1sXIuvuel1Xhk6gZ27mYbB0Ad+v8EBq70cwNTA8rnKbsWZXSFc1FXZ1yMXNc7IROtO5nsnDz28MTPlQAVACB7BOncYAurvYP+cL/8QAFEsodqLgBP2zr/ptNpKbM/Ja2+qv8QIDAQAB;'

# Name = host label ('@' is the bare domain); Want = any one of these values is enough.
$checks = @(
    @{ Name = '@'; Type = 'MX'; Want = @('10 mypropertybox-co-uk.mail.protection.outlook.com') }
    @{ Name = '@'; Type = 'TXT'; Want = @('v=spf1 ip4:82.148.254.158 ip4:37.244.88.0/24 include:spf.protection.outlook.com include:sendgrid.net -all') }
    @{ Name = '@'; Type = 'TXT'; Want = @('MS=ms99992238') }
    @{ Name = '@'; Type = 'TXT'; Want = @('MS=D4794902AF88D71E94EAEA2046C9CF50B5A1B0C8') }
    @{ Name = '@'; Type = 'TXT'; Want = @('apple-domain-verification=wiYtmCuQQvawl22K') }
    @{ Name = 'autodiscover'; Type = 'CNAME'; Want = @('autodiscover.outlook.com') }
    @{ Name = 'selector1._domainkey'; Type = 'CNAME'; Want = @('selector1-mypropertybox-co-uk._domainkey.mypropertyboxonline.w-v1.dkim.mail.microsoft') }
    @{ Name = 'selector2._domainkey'; Type = 'CNAME'; Want = @('selector2-mypropertybox-co-uk._domainkey.mypropertyboxonline.w-v1.dkim.mail.microsoft') }
    @{ Name = 'enterpriseregistration'; Type = 'CNAME'; Want = @('enterpriseregistration.windows.net') }
    @{ Name = 'enterpriseenrollment'; Type = 'CNAME'; Want = @('enterpriseenrollment-s.manage.microsoft.com') }
    @{ Name = '_dmarc'; Type = 'TXT'; Want = @('v=DMARC1; p=none; rua=mailto:dmarc@aspire.uriports.com; ruf=mailto:dmarc@aspire.uriports.com; fo=1:d:s;') }
    @{ Name = 'default._domainkey'; Type = 'TXT'; Want = @($dkimDefault) }
    @{ Name = 'google._domainkey'; Type = 'TXT'; Want = @($dkimGoogle) }
    @{ Name = 's1._domainkey'; Type = 'CNAME'; Want = @('s1.domainkey.u2309105.wl106.sendgrid.net') }
    @{ Name = 's2._domainkey'; Type = 'CNAME'; Want = @('s2.domainkey.u2309105.wl106.sendgrid.net') }
    @{ Name = 'mail'; Type = 'A'; Want = @($oldIp); Chain = $true }
    @{ Name = 'old'; Type = 'A'; Want = @($oldIp) }
    @{ Name = 'asuid'; Type = 'TXT'; Want = @($verify) }
    @{ Name = 'asuid.www'; Type = 'TXT'; Want = @($verify) }
)

if ($Phase -eq 'mirror') {
    $checks += @{ Name = '@'; Type = 'A'; Want = @($oldIp) }
    $checks += @{ Name = 'www'; Type = 'A'; Want = @($oldIp) }
}
else {
    $checks += @{ Name = '@'; Type = 'A'; Want = $azureIps }
    $checks += @{ Name = 'www'; Type = 'CNAME'; Want = @('mpb-website.azurewebsites.net') }
}

function Normalize([string]$s) { return ($s -replace '\s', '').TrimEnd('.').ToLowerInvariant() }

function Get-Values($fqdn, $type, $chain) {
    try {
        $answers = Resolve-DnsName -Name $fqdn -Type $type -Server $Server -DnsOnly -NoHostsFile -ErrorAction Stop
    }
    catch { return @() }
    $out = @()
    foreach ($a in $answers) {
        if ($a.Section -ne 'Answer' -or [string]$a.Type -ne $type) { continue }
        if (-not $chain -and (Normalize $a.Name) -ne (Normalize $fqdn)) { continue }
        switch ($type) {
            'A' { $out += [string]$a.IPAddress }
            'CNAME' { $out += [string]$a.NameHost }
            'NS' { $out += [string]$a.NameHost }
            'MX' { $out += ('{0} {1}' -f $a.Preference, $a.NameExchange) }
            'TXT' { $out += ($a.Strings -join '') }
        }
    }
    return $out
}

Write-Host "Checking $d against $Server (phase: $Phase)`n"
$fails = 0
foreach ($c in $checks) {
    $fqdn = if ($c.Name -eq '@') { $d } else { "$($c.Name).$d" }
    $have = @(Get-Values $fqdn $c.Type ([bool]$c.Chain))
    $ok = $false
    foreach ($h in $have) { foreach ($w in $c.Want) { if ((Normalize $h) -eq (Normalize $w)) { $ok = $true } } }
    $short = $c.Want[0]
    if ($short.Length -gt 60) { $short = $short.Substring(0, 57) + '...' }
    if ($ok) { Write-Host ('[PASS] {0,-6} {1,-30} {2}' -f $c.Type, $c.Name, $short) -ForegroundColor Green }
    else {
        $fails++
        Write-Host ('[FAIL] {0,-6} {1,-30} want {2}' -f $c.Type, $c.Name, $short) -ForegroundColor Red
        if ($have.Count -gt 0) { Write-Host ("         found: " + (($have | ForEach-Object { if ($_.Length -gt 60) { $_.Substring(0, 57) + '...' } else { $_ } }) -join ' | ')) -ForegroundColor Yellow }
        else { Write-Host '         found: nothing' -ForegroundColor Yellow }
    }
}

$ns = @(Get-Values $d 'NS' $false)
Write-Host ("`nNameservers this server reports: " + ($(if ($ns.Count) { $ns -join ', ' } else { '(none)' })))
if ($fails -eq 0) { Write-Host "`nAll $($checks.Count) checks passed." -ForegroundColor Green }
else { Write-Host "`n$fails of $($checks.Count) checks FAILED." -ForegroundColor Red }
exit $fails
