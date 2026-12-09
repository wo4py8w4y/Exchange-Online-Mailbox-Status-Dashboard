(function (root, factory) {
    "use strict";
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    root.MailboxReporting = api;
})(typeof window === "undefined" ? globalThis : window, function () {
    "use strict";

    const DAY_MS = 86400000;

    function finiteNumber(value) {
        if (value === null || value === undefined || value === "") return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function daysSince(value, now = Date.now()) {
        const date = value instanceof Date ? value : new Date(value);
        if (!value || Number.isNaN(date.getTime())) return null;
        return Math.max(0, Math.floor((now - date.getTime()) / DAY_MS));
    }

    function statusOf(mailbox, warningThreshold = 85, criticalThreshold = 94) {
        const quota = finiteNumber(mailbox.quotaGB);
        const usage = finiteNumber(mailbox.usagePercent);
        if (quota === null || quota <= 0) return "unlimited";
        if ((usage ?? 0) >= 100) return "over";
        if ((usage ?? 0) >= criticalThreshold) return "critical";
        if ((usage ?? 0) >= warningThreshold) return "warning";
        return "healthy";
    }

    function aggregate(mailboxes, now = Date.now()) {
        const summary = {
            mailboxCount: mailboxes.length,
            primaryGB: 0,
            archiveGB: 0,
            archiveCount: 0,
            warningCount: 0,
            criticalCount: 0,
            overQuotaCount: 0,
            inactive90Count: 0,
            licenseGapCount: 0,
            noRetentionPolicyCount: 0,
            delegationCount: 0,
            archiveUnavailableCount: 0,
            permissionUnavailableCount: 0,
            retentionUnavailableCount: 0
        };
        let knownArchiveValues = 0;

        for (const mailbox of mailboxes) {
            const status = mailbox.status || statusOf(mailbox);
            summary.primaryGB += finiteNumber(mailbox.totalGB) ?? 0;
            const archiveGB = finiteNumber(mailbox.archiveGB);
            if (archiveGB === null) {
                summary.archiveUnavailableCount++;
            } else {
                summary.archiveGB += archiveGB;
                knownArchiveValues++;
            }
            summary.archiveCount += mailbox.archiveEnabled ? 1 : 0;
            summary.warningCount += status === "warning" ? 1 : 0;
            summary.criticalCount += status === "critical" ? 1 : 0;
            summary.overQuotaCount += status === "over" ? 1 : 0;
            const inactiveDays = daysSince(mailbox.lastLogon, now);
            summary.inactive90Count += inactiveDays === null || inactiveDays >= 90 ? 1 : 0;
            summary.licenseGapCount += mailbox.licenseRequired === true && mailbox.hasLicense === false ? 1 : 0;
            if (mailbox.retentionPolicy === null || mailbox.retentionPolicy === undefined) {
                summary.retentionUnavailableCount++;
            } else {
                summary.noRetentionPolicyCount += !mailbox.retentionPolicy ? 1 : 0;
            }
            if (Array.isArray(mailbox.permissions)) {
                summary.delegationCount += mailbox.permissions.length;
            } else {
                summary.permissionUnavailableCount++;
            }
        }

        if (knownArchiveValues === 0) summary.archiveGB = null;
        return summary;
    }

    function buildReport(type, mailboxes, now = Date.now()) {
        if (!Array.isArray(mailboxes)) throw new TypeError("Mailboxes must be an array.");

        if (type === "capacity") {
            return {
                title: "Mailbox capacity",
                headers: ["Mailbox", "SMTP address", "Type", "Primary GB", "Archive GB", "Quota GB", "Usage percent", "Status"],
                rows: mailboxes
                    .slice()
                    .sort((a, b) => (finiteNumber(b.usagePercent) ?? -1) - (finiteNumber(a.usagePercent) ?? -1))
                    .map(mailbox => [
                        mailbox.name, mailbox.smtp, mailbox.type, mailbox.totalGB, mailbox.archiveGB,
                        mailbox.quotaGB ?? "", mailbox.usagePercent ?? "", mailbox.status || statusOf(mailbox)
                    ])
            };
        }

        if (type === "activity") {
            return {
                title: "Mailbox activity",
                headers: ["Mailbox", "SMTP address", "Last logon UTC", "Days inactive", "Status"],
                rows: mailboxes
                    .slice()
                    .sort((a, b) => (daysSince(b.lastLogon, now) ?? Infinity) - (daysSince(a.lastLogon, now) ?? Infinity))
                    .map(mailbox => [
                        mailbox.name, mailbox.smtp, mailbox.lastLogon ? new Date(mailbox.lastLogon).toISOString() : "",
                        daysSince(mailbox.lastLogon, now) ?? "", mailbox.status || statusOf(mailbox)
                    ])
            };
        }

        if (type === "licensing") {
            return {
                title: "Mailbox licensing",
                headers: ["Mailbox", "SMTP address", "Mailbox type", "License required", "License assigned", "License type", "Compliance"],
                rows: mailboxes.map(mailbox => [
                    mailbox.name, mailbox.smtp, mailbox.type, mailbox.licenseRequired,
                    mailbox.hasLicense, mailbox.licenseType,
                    mailbox.licenseRequired === true && mailbox.hasLicense === false ? "Gap" :
                        mailbox.licenseRequired === false || (mailbox.licenseRequired === true && mailbox.hasLicense === true) ?
                            "Compliant" : "Unknown"
                ])
            };
        }

        if (type === "permissions") {
            const rows = [];
            for (const mailbox of mailboxes) {
                for (const permission of Array.isArray(mailbox.permissions) ? mailbox.permissions : []) {
                    rows.push([
                        mailbox.name, mailbox.smtp, permission.User ?? permission.user ?? "",
                        [].concat(permission.AccessRights ?? permission.accessRights ?? []).join("; "),
                        permission.IsInherited ?? permission.isInherited ?? false
                    ]);
                }
            }
            return {
                title: "Mailbox permissions",
                headers: ["Mailbox", "SMTP address", "Delegate", "Access rights", "Inherited"],
                rows
            };
        }

        if (type === "retention") {
            return {
                title: "Retention and holds",
                headers: ["Mailbox", "SMTP address", "Retention policy", "Litigation hold"],
                rows: mailboxes.map(mailbox => [
                    mailbox.name, mailbox.smtp, mailbox.retentionPolicy, mailbox.litigationHold
                ])
            };
        }

        throw new RangeError(`Unknown report type '${type}'.`);
    }

    function toCsv(report) {
        const quote = value => {
            let text = value === null || value === undefined ? "" : String(value);
            if (typeof value === "string" && /^[\t\r\n ]*[=+\-@]/.test(text)) {
                text = `'${text}`;
            }
            return `"${text.replace(/"/g, "\"\"")}"`;
        };
        return [report.headers, ...report.rows]
            .map(row => row.map(quote).join(","))
            .join("\r\n");
    }

    function classifyPermissionKind(permission) {
        if (!permission || typeof permission !== "object") return "Other";
        const explicit = String(
            permission.PermissionKind ?? permission.permissionKind ??
            permission.PermissionType ?? permission.permissionType ?? ""
        ).trim();
        const normalizedExplicit = explicit.toLowerCase().replace(/[^a-z]/g, "");
        if (normalizedExplicit === "fullaccess") return "FullAccess";
        if (normalizedExplicit === "sendas") return "SendAs";
        if (normalizedExplicit === "sendonbehalf") return "SendOnBehalf";
        if (normalizedExplicit === "readpermission" || normalizedExplicit === "read") return "ReadPermission";

        const rights = []
            .concat(permission.AccessRights ?? permission.accessRights ?? permission.Rights ?? [])
            .map(item => String(item || "").toLowerCase().replace(/[^a-z]/g, ""))
            .join(" ");
        if (rights.includes("sendonbehalf")) return "SendOnBehalf";
        if (rights.includes("sendas")) return "SendAs";
        if (rights.includes("fullaccess")) return "FullAccess";
        if (rights.includes("readpermission") || rights === "read") return "ReadPermission";
        return explicit || "Other";
    }

    function matchesSearchPattern(value, query) {
        const text = String(value || "");
        const raw = String(query || "").trim();
        if (!raw) return true;
        if (!text) return false;
        try {
            if (raw.toLowerCase().startsWith("re:")) {
                return new RegExp(raw.slice(3), "i").test(text);
            }
            if (raw.includes("*") || raw.includes("?")) {
                const escaped = raw.toLowerCase().replace(/[.+^${}()|[\]\\]/g, "\\$&");
                return new RegExp(`^${escaped.replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(text.toLowerCase());
            }
        } catch {
            return false;
        }
        return text.toLowerCase().includes(raw.toLowerCase());
    }

    function buildAccessMap(mailboxes, options = {}) {
        if (!Array.isArray(mailboxes)) throw new TypeError("Mailboxes must be an array.");
        const query = String(options.query || "").trim();
        const kindFilter = String(options.kind || "").trim();
        const principalFilter = String(options.principal || "").trim().toLowerCase();
        const mailboxFilter = String(options.mailboxKey || "").trim().toLowerCase();
        const sharedOnly = Boolean(options.sharedOnly);

        const rows = [];
        let unavailableCount = 0;

        for (const mailbox of mailboxes) {
            if (sharedOnly && !/shared/i.test(String(mailbox.type || ""))) continue;
            if (mailboxFilter) {
                const key = String(mailbox.key || mailbox.guid || mailbox.smtp || "").toLowerCase();
                if (key !== mailboxFilter &&
                    String(mailbox.guid || "").toLowerCase() !== mailboxFilter &&
                    String(mailbox.smtp || "").toLowerCase() !== mailboxFilter) {
                    continue;
                }
            }
            if (mailbox.permissions === null || mailbox.permissions === undefined) {
                unavailableCount++;
                continue;
            }
            if (!Array.isArray(mailbox.permissions)) continue;

            for (const perm of mailbox.permissions) {
                if (!perm || typeof perm !== "object") continue;
                const delegateUser = String(perm.User ?? perm.user ?? perm.Delegate ?? perm.delegateUser ?? "").trim();
                if (!delegateUser) continue;

                const kind = classifyPermissionKind(perm);
                if (kindFilter && kindFilter !== "all") {
                    if (kindFilter === "Other") {
                        if (["FullAccess", "SendAs", "SendOnBehalf"].includes(kind)) continue;
                    } else if (kind !== kindFilter) {
                        continue;
                    }
                }

                if (principalFilter && delegateUser.toLowerCase() !== principalFilter) continue;

                if (query) {
                    const matchMailbox =
                        matchesSearchPattern(mailbox.name, query) ||
                        matchesSearchPattern(mailbox.smtp, query) ||
                        matchesSearchPattern(mailbox.alias, query) ||
                        matchesSearchPattern(mailbox.guid, query);
                    const matchDelegate = matchesSearchPattern(delegateUser, query);
                    if (!matchMailbox && !matchDelegate) continue;
                }

                const accessRights = []
                    .concat(perm.AccessRights ?? perm.accessRights ?? perm.Rights ?? [])
                    .map(String)
                    .filter(Boolean);

                rows.push({
                    exchangeGuid: mailbox.guid || "",
                    mailboxKey: mailbox.key || mailbox.guid || mailbox.smtp || "",
                    mailboxDisplayName: mailbox.name || mailbox.smtp || mailbox.guid || "Unknown mailbox",
                    mailboxSmtpAddress: mailbox.smtp || "",
                    mailboxAlias: mailbox.alias || "",
                    mailboxType: mailbox.type || "Unknown",
                    delegateUser,
                    permissionKind: kind,
                    accessRights: accessRights.length ? accessRights : [kind],
                    isInherited: Boolean(perm.IsInherited ?? perm.isInherited),
                    deny: Boolean(perm.Deny ?? perm.deny)
                });
            }
        }

        rows.sort((a, b) =>
            a.delegateUser.localeCompare(b.delegateUser, undefined, { sensitivity: "base" }) ||
            a.mailboxDisplayName.localeCompare(b.mailboxDisplayName, undefined, { sensitivity: "base" })
        );

        const principalMap = new Map();
        const distinctMailboxes = new Set();

        for (const row of rows) {
            distinctMailboxes.add((row.exchangeGuid || row.mailboxSmtpAddress || row.mailboxDisplayName).toLowerCase());
            const pKey = row.delegateUser.toLowerCase();
            let principal = principalMap.get(pKey);
            if (!principal) {
                principal = {
                    delegateUser: row.delegateUser,
                    fullAccessCount: 0,
                    sendAsCount: 0,
                    sendOnBehalfCount: 0,
                    readCount: 0,
                    otherCount: 0,
                    mailboxLinks: new Map()
                };
                principalMap.set(pKey, principal);
            }

            if (row.permissionKind === "FullAccess") principal.fullAccessCount++;
            else if (row.permissionKind === "SendAs") principal.sendAsCount++;
            else if (row.permissionKind === "SendOnBehalf") principal.sendOnBehalfCount++;
            else if (row.permissionKind === "ReadPermission") principal.readCount++;
            else principal.otherCount++;

            const mKey = (row.exchangeGuid || row.mailboxSmtpAddress || row.mailboxDisplayName).toLowerCase();
            let link = principal.mailboxLinks.get(mKey);
            if (!link) {
                link = {
                    exchangeGuid: row.exchangeGuid,
                    mailboxKey: row.mailboxKey,
                    displayName: row.mailboxDisplayName,
                    primarySmtpAddress: row.mailboxSmtpAddress,
                    alias: row.mailboxAlias,
                    type: row.mailboxType,
                    permissionKinds: [],
                    accessRights: []
                };
                principal.mailboxLinks.set(mKey, link);
            }
            if (!link.permissionKinds.includes(row.permissionKind)) {
                link.permissionKinds.push(row.permissionKind);
            }
            for (const right of row.accessRights) {
                if (!link.accessRights.includes(right)) link.accessRights.push(right);
            }
        }

        const principals = [...principalMap.values()]
            .map(p => {
                const links = [...p.mailboxLinks.values()].sort((a, b) =>
                    a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" })
                );
                return {
                    delegateUser: p.delegateUser,
                    mailboxCount: links.length,
                    fullAccessCount: p.fullAccessCount,
                    sendAsCount: p.sendAsCount,
                    sendOnBehalfCount: p.sendOnBehalfCount,
                    readCount: p.readCount,
                    otherCount: p.otherCount,
                    mailboxes: links
                };
            })
            .sort((a, b) =>
                b.mailboxCount - a.mailboxCount ||
                a.delegateUser.localeCompare(b.delegateUser, undefined, { sensitivity: "base" })
            );

        return {
            principalCount: principals.length,
            delegationCount: rows.length,
            mailboxesWithDelegatesCount: distinctMailboxes.size,
            unavailableCount,
            principals,
            rows
        };
    }

    return {
        aggregate,
        buildAccessMap,
        buildReport,
        classifyPermissionKind,
        daysSince,
        finiteNumber,
        matchesSearchPattern,
        statusOf,
        toCsv
    };
});
