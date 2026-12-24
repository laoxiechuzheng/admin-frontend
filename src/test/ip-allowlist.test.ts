import { describe, expect, test } from "vitest"

import {
    entriesCoverIP,
    noteIssue,
    parseBulkAllowlistInput,
    parseRule,
    trimSpace,
} from "../lib/ip-allowlist"

describe("Web allowlist rule normalization", () => {
    test.each([
        [" \u0085159.195.93.106/32\u3000", "159.195.93.106"],
        ["10.0.0.42/24", "10.0.0.0/24"],
        ["255.255.255.255/1", "128.0.0.0/1"],
        ["2402:1f00:8000:800::6cd/48", "2402:1f00:8000::/48"],
        ["2402:1F00:8000:0800:0:0:0:06CD/128", "2402:1f00:8000:800::6cd"],
        ["fe80::1%eth0", "fe80::1"],
        ["2001:0:0:1:0:0:2:3", "2001::1:0:0:2:3"],
        ["2001:1:0:2:3:4:5:6", "2001:1:0:2:3:4:5:6"],
        ["::1", "::1"],
        ["2001:db8::192.0.2.1", "2001:db8::c000:201"],
        ["::ffff:192.0.2.1", "192.0.2.1"],
        ["::ffff:c000:201/128", "192.0.2.1"],
        ["::FFFF:10.0.0.42/120", "10.0.0.0/24"],
        ["::ffff:192.0.2.1%eth0", "192.0.2.1"],
    ])("normalizes %s and is idempotent", (input, cidr) => {
        expect(parseRule(input)).toEqual({ cidr })
        expect(parseRule(cidr)).toEqual({ cidr })
    })

    test.each([
        [" \t\r\n", "empty"],
        ["0.0.0.0/0", "zero_prefix"],
        ["::/0", "zero_prefix"],
        ["2001:db8::/0", "zero_prefix"],
        ["::ffff:1.2.3.4/96", "zero_prefix"],
        ["::ffff:1.2.3.4/95", "mapped_prefix"],
        ["::ffff:c000:201/0", "mapped_prefix"],
        ["0.0.0.0", "unspecified"],
        ["::", "unspecified"],
        ["::ffff:0.0.0.0", "unspecified"],
        ["::1/64", "unspecified"],
        ["0.1.2.3/8", "unspecified"],
        ["10.0.0.1/1", "unspecified"],
    ])("reports the contract reason for %s", (input, reason) => {
        expect(parseRule(input)).toEqual({ reason })
    })

    test.each([
        "[::1]",
        "[::1]:443",
        "1.2.3.4:8080",
        "1.2.3.4/33",
        "1.2.3.4/01",
        "1.2.3.4/+1",
        "1.2.3.4/",
        "1.2.3.4/1/2",
        "1.2.3.4%eth0",
        "1.2.3.04",
        "1.2.3.256",
        "1.2.3",
        "1.2.3.4.5",
        "1.2..4",
        "1.2.3.4 /32",
        "fe80::1%eth0/64",
        "fe80::1%",
        "fe80::1/129",
        "::ffff:192.00.2.1",
        "1::2::3",
        ":::1",
        "1:::",
        "1:2:3:4:5:6:7:8::",
        "1:2:3:4:5:6:7",
        "1:2:3:4:5:6:7:8:9",
        "1:2:3:4:5:6:00000:8",
        "1:2:3:4:5:6:7:192.0.2.1",
        "1.2.3.4::",
        "example.org",
    ])("rejects malformed input %s", (input) => {
        expect(parseRule(input)).toEqual({ reason: "malformed" })
    })

    test("trims by Unicode White_Space and counts note code points after trimming", () => {
        expect(trimSpace("\u0085 a b \u00a0")).toBe("a b")
        expect(trimSpace("\ufeff")).toBe("\ufeff")
        expect(noteIssue("\t" + "😀".repeat(120) + "\r\n", 120)).toBeUndefined()
        expect(noteIssue("😀".repeat(120) + "字", 120)).toBe("note_too_long")
        for (const ch of ["\n", "\r", "\t", "\x00", "\x1f", "\x7f"]) {
            expect(noteIssue("word" + ch + "word", 1)).toBe("note_control_char")
        }
    })
})

describe("Web allowlist coverage", () => {
    test("matches bare addresses exactly, without WAF /64 grouping", () => {
        const entries = [{ cidr: "2402:1f00:8000:800::6cd" }, { cidr: "159.195.93.106" }]
        expect(entriesCoverIP(entries, "2402:1f00:8000:800::6cd")).toBe(true)
        expect(entriesCoverIP(entries, "2402:1f00:8000:800::6ce")).toBe(false)
        expect(entriesCoverIP(entries, "159.195.93.107")).toBe(false)
        expect(entriesCoverIP(entries, "::ffff:159.195.93.106")).toBe(true)
        expect(entriesCoverIP(entries, "::159.195.93.106")).toBe(false)
        expect(entriesCoverIP([{ cidr: "fe80::1" }], "fe80::1%eth0")).toBe(true)
    })

    test("matches CIDR across non-byte prefix boundaries and mapped addresses", () => {
        const entries = [{ cidr: "2001:db8:1:2:8000::f/65" }, { cidr: "::ffff:192.0.2.159/121" }]
        expect(entriesCoverIP(entries, "2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe(true)
        expect(entriesCoverIP(entries, "2001:db8:1:2:7fff:ffff:ffff:ffff")).toBe(false)
        expect(entriesCoverIP(entries, "192.0.2.128")).toBe(true)
        expect(entriesCoverIP(entries, "192.0.2.127")).toBe(false)
    })

    test("fails closed for bad IPs and rules", () => {
        for (const ip of ["", " ::1 ", "1.2.3.4/32", "::", "0.0.0.0", "[::1]", "1.2.3.4:80"]) {
            expect(entriesCoverIP([{ cidr: "::1" }, { cidr: "1.2.3.4" }], ip)).toBe(false)
        }
        expect(entriesCoverIP([{ cidr: "0.0.0.0/0" }, { cidr: "broken" }], "1.2.3.4")).toBe(false)
    })
})

describe("Web allowlist bulk import", () => {
    test("parses mixed separators, per-segment and per-line notes, and canonical duplicates", () => {
        const result = parseBulkAllowlistInput(
            "10.0.0.42/24, 1.1.1.1\t2.2.2.2 双  出口; 3.3.3.3\r\n" +
                "\n2402:1f00:8000:800::6cd, fe80::1%eth0 #  IPv6, office; #1  \n" +
                "::ffff:1.1.1.1 3.3.3.3/32; 4.4.4.4, 4.4.4.4",
            [{ cidr: "10.0.0.8/24" }],
            120,
        )
        expect(result).toEqual({
            entries: [
                { cidr: "1.1.1.1", note: "双  出口" },
                { cidr: "2.2.2.2", note: "双  出口" },
                { cidr: "3.3.3.3", note: "" },
                { cidr: "2402:1f00:8000:800::6cd", note: "IPv6, office; #1" },
                { cidr: "fe80::1", note: "IPv6, office; #1" },
                { cidr: "4.4.4.4", note: "" },
            ],
            errors: [],
            skipped: [
                { line: 1, raw: "10.0.0.42/24" },
                { line: 4, raw: "::ffff:1.1.1.1", first: 1 },
                { line: 4, raw: "3.3.3.3/32", first: 1 },
                { line: 4, raw: "4.4.4.4", first: 4 },
            ],
        })
    })

    test("retains all errors and physical line numbers without losing valid neighbors", () => {
        const result = parseBulkAllowlistInput(
            "\nbad; 1.2.3.4:80 1.2.3.4 [::1]\n::/0\n2.2.2.2 # 😀😀😀\n" +
                "3.3.3.3 a\tb\n2.2.2.2 # 😀😀\n# no address",
            [],
            2,
        )
        expect(result.errors).toEqual([
            { line: 2, raw: "bad", reason: "malformed" },
            { line: 2, raw: "1.2.3.4:80", reason: "malformed" },
            { line: 2, raw: "[::1]", reason: "malformed" },
            { line: 3, raw: "::/0", reason: "zero_prefix" },
            { line: 4, raw: "2.2.2.2", reason: "note_too_long" },
            { line: 5, raw: "3.3.3.3", reason: "note_control_char" },
            { line: 7, raw: "# no address", reason: "empty" },
        ])
        expect(result.entries).toEqual([
            { cidr: "1.2.3.4", note: "" },
            { cidr: "2.2.2.2", note: "😀😀" },
        ])
        expect(result.skipped).toEqual([])
    })

    test("does not truncate an over-limit preview or errors beyond the first 50", () => {
        const entries = Array.from({ length: 501 }, (_, i) => `10.0.${i >> 8}.${i % 256}`)
        const result = parseBulkAllowlistInput(entries.join(",") + "\nbad".repeat(51), [], 120)
        expect(result.entries).toHaveLength(501)
        expect(result.errors).toHaveLength(51)
        expect(result.errors[50].line).toBe(52)
    })
})
