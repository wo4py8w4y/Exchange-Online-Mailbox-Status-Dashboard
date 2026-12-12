$collectorRoot = Split-Path -Path $PSScriptRoot -Parent
$repositoryRoot = Split-Path -Path $collectorRoot -Parent
$webRoot = Join-Path $repositoryRoot "Web"
$reportingPath = Join-Path $webRoot "modern\reporting.js"

Describe "Exchange Control Center web reporting" {
    It "preserves missing usage through normalization and quota distribution" {
        $node = Get-Command node -ErrorAction Stop
        $modernPath = Join-Path $webRoot "modern\modern.js"
        $script = @'
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const context = { document: { body: { dataset: {} }, addEventListener() {} }, window: { location: { href: 'http://localhost/' } }, URL };
vm.createContext(context);
vm.runInContext(fs.readFileSync(process.argv[1], 'utf8'), context);
vm.runInContext(`
    const records = [0, 24.9, 25, 50, 70, 85, 94, 100, 145]
        .map(usage => normaliseMailbox({ Current: { QuotaGB: 100, UsagePercent: usage } }));
    records.push(normaliseMailbox({ Current: { QuotaGB: 100 } }));
    records.push(normaliseMailbox({ Current: { QuotaGB: 100, SizeGB: 0 } }));
    records.push(normaliseMailbox({ Current: { QuotaGB: null } }));
    const distribution = quotaDistribution(records);
    globalThis.result = { counts: distribution.bins.map(b => b.value), excluded: distribution.excluded,
        missingUsage: records[9].usagePercent, zeroUsage: records[10].usagePercent,
        markup: quotaOrbit(distribution), empty: quotaOrbit(quotaDistribution([])) };
`, context);
assert.deepStrictEqual(Array.from(context.result.counts), [3, 1, 1, 1, 1, 1, 2]);
assert.strictEqual(context.result.missingUsage, null);
assert.strictEqual(context.result.zeroUsage, 0);
assert.strictEqual(context.result.excluded, 2);
assert.match(context.result.markup, /outer guide = 3/);
assert.match(context.result.markup, /100% and above/);
assert.match(context.result.markup, /2 excluded/);
assert.doesNotMatch(context.result.empty, /NaN|Infinity/);
'@
        & $node.Source -e $script $modernPath
        $LASTEXITCODE | Should Be 0
    }

    It "builds stable aggregate and report values from normalized mailboxes" {
        $node = Get-Command node -ErrorAction Stop
        $script = @"
const reporting = require(process.argv[1]);
const now = Date.parse('2026-11-27T00:00:00Z');
const mailboxes = [
  { name: 'Warning mailbox', smtp: 'warning@contoso.com', type: 'UserMailbox', totalGB: 90, archiveGB: 10, quotaGB: 100, usagePercent: 90, status: 'warning', archiveEnabled: true, lastLogon: '2026-11-26T00:00:00Z', licenseRequired: true, hasLicense: false, licenseType: '', retentionPolicy: '', litigationHold: false, permissions: [{ User: 'delegate@contoso.com', AccessRights: ['FullAccess'], IsInherited: false }] },
  { name: 'Over quota mailbox', smtp: 'over@contoso.com', type: 'SharedMailbox', totalGB: 55, archiveGB: 0, quotaGB: 50, usagePercent: 110, status: 'over', archiveEnabled: false, lastLogon: '2026-01-01T00:00:00Z', licenseRequired: false, hasLicense: false, licenseType: '', retentionPolicy: 'Default MRM Policy', litigationHold: true, permissions: [] }
];
const summary = reporting.aggregate(mailboxes, now);
const capacity = reporting.buildReport('capacity', mailboxes, now);
const permissions = reporting.buildReport('permissions', mailboxes, now);
const unavailableSummary = reporting.aggregate([
  { totalGB: 1, archiveGB: null, quotaGB: null, usagePercent: null, lastLogon: '2026-01-01', licenseRequired: null, hasLicense: true, retentionPolicy: null, permissions: null }
], now);
const licensing = reporting.buildReport('licensing', [
  { name: 'Graph mailbox', smtp: 'graph@contoso.com', type: 'UserMailbox', licenseRequired: null, hasLicense: true, licenseType: 'EXO_P2' }
], now);
const formulaCsv = reporting.toCsv({ headers: ['Mailbox'], rows: [['=HYPERLINK("https://example.test")']] });
console.log(JSON.stringify({
  summary,
  firstCapacityMailbox: capacity.rows[0][0],
  permissionRows: permissions.rows.length,
  csvHeader: reporting.toCsv(capacity).split('\\r\\n')[0],
  unknownStatus: reporting.statusOf({ quotaGB: null, usagePercent: null }),
  unavailableSummary,
  unknownLicenseCompliance: licensing.rows[0][6],
  formulaCsv
}));
"@
        $raw = & $node.Source -e $script $reportingPath 2>&1
        $LASTEXITCODE | Should Be 0
        $result = (($raw | Out-String).Trim() | ConvertFrom-Json)

        $result.summary.mailboxCount | Should Be 2
        $result.summary.primaryGB | Should Be 145
        $result.summary.warningCount | Should Be 1
        $result.summary.overQuotaCount | Should Be 1
        $result.summary.inactive90Count | Should Be 1
        $result.summary.licenseGapCount | Should Be 1
        $result.summary.noRetentionPolicyCount | Should Be 1
        $result.summary.delegationCount | Should Be 1
        $result.firstCapacityMailbox | Should Be "Over quota mailbox"
        $result.permissionRows | Should Be 1
        $result.csvHeader | Should Match '"Mailbox","SMTP address".*"Status"'
        $result.unknownStatus | Should Be "unlimited"
        $result.unavailableSummary.archiveGB | Should BeNullOrEmpty
        $result.unavailableSummary.archiveUnavailableCount | Should Be 1
        $result.unavailableSummary.permissionUnavailableCount | Should Be 1
        $result.unavailableSummary.retentionUnavailableCount | Should Be 1
        $result.unknownLicenseCompliance | Should Be "Unknown"
        $result.formulaCsv | Should Match "'=HYPERLINK"
    }

    It "rejects an unknown report type instead of producing a misleading empty export" {
        $node = Get-Command node -ErrorAction Stop
        $script = @"
const reporting = require(process.argv[1]);
try {
  reporting.buildReport('invented', []);
  process.exitCode = 2;
} catch (error) {
  console.log(error.name + ':' + error.message);
}
"@
        $raw = & $node.Source -e $script $reportingPath 2>&1
        $LASTEXITCODE | Should Be 0
        (($raw | Out-String).Trim()) | Should Match "^RangeError:Unknown report type"
    }

    It "keeps the control center entry point wired to reports, settings, and compatibility views" {
        $index = Get-Content -LiteralPath (Join-Path $webRoot "index.html") -Raw
        $index | Should Match 'id="collectionHealth"'
        $index | Should Match 'href="reports\.html"'
        $index | Should Match 'href="settings\.html"'
        $index | Should Match 'href="classic\.html"'
        $index | Should Match 'src="modern/reporting\.js"'
        $index | Should Match 'data-nav="reports"'
        $index | Should Match 'href="installation\.html"'
        Test-Path -LiteralPath (Join-Path $webRoot "reports.html") | Should Be $true
        Test-Path -LiteralPath (Join-Path $webRoot "settings.html") | Should Be $true
        Test-Path -LiteralPath (Join-Path $webRoot "classic.html") | Should Be $true
        Test-Path -LiteralPath (Join-Path $webRoot "installation.html") | Should Be $true
    }

    It "builds Aspire-compatible permissions and access map aggregations with wildcard and shared filtering" {
        $node = Get-Command node -ErrorAction Stop
        $script = @"
const reporting = require(process.argv[1]);
const mailboxes = [
  {
    guid: '11111111-1111-4111-8111-111111111111',
    name: 'Finance Shared',
    smtp: 'finance@contoso.com',
    alias: 'finance',
    type: 'SharedMailbox',
    permissions: [
      { User: 'alice@contoso.com', PermissionType: 'FullAccess', AccessRights: ['FullAccess'], IsInherited: false },
      { User: 'alice@contoso.com', PermissionType: 'SendAs', AccessRights: ['SendAs'], IsInherited: false },
      { User: 'bob@contoso.com', AccessRights: ['SendOnBehalf'], IsInherited: false }
    ]
  },
  {
    guid: '22222222-2222-4222-8222-222222222222',
    name: 'Executive User',
    smtp: 'exec@contoso.com',
    alias: 'exec',
    type: 'UserMailbox',
    permissions: [
      { User: 'alice@contoso.com', AccessRights: ['FullAccess'], IsInherited: false }
    ]
  },
  {
    guid: '33333333-3333-4333-8333-333333333333',
    name: 'Graph Mailbox',
    smtp: 'graph@contoso.com',
    alias: 'graph',
    type: 'UserMailbox',
    permissions: null
  }
];
const full = reporting.buildAccessMap(mailboxes);
const sharedOnly = reporting.buildAccessMap(mailboxes, { sharedOnly: true });
const delegateWildcard = reporting.buildAccessMap(mailboxes, { query: 'bob@*' });
const sendAsOnly = reporting.buildAccessMap(mailboxes, { kind: 'SendAs' });
console.log(JSON.stringify({
  principalCount: full.principalCount,
  delegationCount: full.delegationCount,
  mailboxesWithDelegatesCount: full.mailboxesWithDelegatesCount,
  unavailableCount: full.unavailableCount,
  topDelegate: full.principals[0].delegateUser,
  topDelegateMailboxes: full.principals[0].mailboxCount,
  topDelegateFull: full.principals[0].fullAccessCount,
  topDelegateSendAs: full.principals[0].sendAsCount,
  sharedDelegations: sharedOnly.delegationCount,
  wildcardPrincipals: delegateWildcard.principalCount,
  wildcardKind: delegateWildcard.rows[0].permissionKind,
  sendAsDelegations: sendAsOnly.delegationCount
}));
"@
        $raw = & $node.Source -e $script $reportingPath 2>&1
        $LASTEXITCODE | Should Be 0
        $result = (($raw | Out-String).Trim() | ConvertFrom-Json)

        $result.principalCount | Should Be 2
        $result.delegationCount | Should Be 4
        $result.mailboxesWithDelegatesCount | Should Be 2
        $result.unavailableCount | Should Be 1
        $result.topDelegate | Should Be "alice@contoso.com"
        $result.topDelegateMailboxes | Should Be 2
        $result.topDelegateFull | Should Be 2
        $result.topDelegateSendAs | Should Be 1
        $result.sharedDelegations | Should Be 3
        $result.wildcardPrincipals | Should Be 1
        $result.wildcardKind | Should Be "SendOnBehalf"
        $result.sendAsDelegations | Should Be 1
    }

    It "enforces a consistent Exchange Control Center shell and styling across every page" {
        $pages = @(
            "index.html", "mailbox.html", "thresholds.html", "permissions.html",
            "accessmap.html", "licensing.html", "retentionpolicy.html", "history.html",
            "reports.html", "backups.html", "scope.html", "validate.html",
            "settings.html", "installation.html", "classic.html",
            "modern\index.html", "modern\mailbox.html"
        )
        foreach ($page in $pages) {
            $path = Join-Path $webRoot $page
            Test-Path -LiteralPath $path | Should Be $true
            $html = Get-Content -LiteralPath $path -Raw
            $html | Should Match 'modern\.css'
            $html | Should Match 'class="shell"'
            $html | Should Match 'class="sidebar"'
            $html | Should Match 'class="topbar"'
            $html | Should Match 'Exchange Control Center'
        }
    }

    It "ships valid themes with the background and accent fields required by the UI" {
        $themes = Get-Content -LiteralPath (Join-Path $webRoot "modern\themes.json") -Raw | ConvertFrom-Json
        @($themes).Count | Should BeGreaterThan 7
        foreach ($theme in @($themes)) {
            $theme.name | Should Not BeNullOrEmpty
            $theme.background | Should Match "^#[0-9A-Fa-f]{6}$"
            $theme.foreground | Should Match "^#[0-9A-Fa-f]{6}$"
            $theme.blue | Should Match "^#[0-9A-Fa-f]{6}$"
        }
    }
}
