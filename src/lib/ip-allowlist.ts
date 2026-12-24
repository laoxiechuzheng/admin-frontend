export type Entry = { cidr: string; note?: string }
export type Reason =
    | "empty"
    | "malformed"
    | "unspecified"
    | "zero_prefix"
    | "mapped_prefix"
    | "note_too_long"
    | "note_control_char"

type Prefix = { network: bigint; width: number; bits: number }
type Invalid = { reason: Reason }

// Use the same Unicode whitespace set as Go strings.TrimSpace (unlike JS trim).
export function trimSpace(raw: string): string {
    let start = 0
    let end = raw.length
    while (start < end && /\p{White_Space}/u.test(raw[start])) start++
    while (end > start && /\p{White_Space}/u.test(raw[end - 1])) end--
    return raw.slice(start, end)
}

export function noteIssue(raw: string, max: number): Reason | undefined {
    const note = trimSpace(raw)
    let count = 0
    for (const char of note) {
        if (char.charCodeAt(0) < 32 || char === "\x7f") return "note_control_char"
        count++
    }
    if (count > max) return "note_too_long"
}

function ipv4(raw: string): bigint | undefined {
    const octets = raw.split(".", 5)
    if (octets.length !== 4) return
    let value = 0n
    for (const octet of octets) {
        if (!/^(0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255) return
        value = (value << 8n) | BigInt(octet)
    }
    return value
}

function ipv6(raw: string): bigint | undefined {
    const zone = raw.indexOf("%")
    if (zone === raw.length - 1) return
    let address = zone < 0 ? raw : raw.slice(0, zone)
    if (address.includes(".")) {
        // An embedded IPv4 address occupies the last two 16-bit groups.
        const tail = address.lastIndexOf(":") + 1
        const value = ipv4(address.slice(tail))
        if (!tail || value === undefined) return
        address =
            address.slice(0, tail) +
            (value >> 16n).toString(16) +
            ":" +
            (value & 0xffffn).toString(16)
    }

    const halves = address.split("::", 3)
    if (halves.length > 2) return
    const left = halves[0] ? halves[0].split(":", 9) : []
    const right = halves[1] ? halves[1].split(":", 9) : []
    const missing = 8 - left.length - right.length
    if (halves.length === 1 ? missing !== 0 : missing < 1) return
    const groups = [...left, ...Array<string>(missing).fill("0"), ...right]
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return
    return BigInt("0x" + groups.map((group) => group.padStart(4, "0")).join(""))
}

function parsePrefix(input: string): Prefix | Invalid {
    if (!input) return { reason: "empty" }
    const [address, length, extra] = input.split("/", 3)
    if (
        extra !== undefined ||
        (length !== undefined && (address.includes("%") || !/^(0|[1-9]\d{0,2})$/.test(length)))
    ) {
        return { reason: "malformed" }
    }
    let width = address.includes(":") ? 128 : 32
    let bits = length === undefined ? width : Number(length)
    let value = width === 32 ? ipv4(address) : ipv6(address)
    if (value === undefined || bits > width) return { reason: "malformed" }

    // Unmap before masking so IPv4 and ::ffff:IPv4 share a family and a duplicate key.
    if (width === 128 && value >> 32n === 0xffffn) {
        if (bits < 96) return { reason: "mapped_prefix" }
        width = 32
        bits -= 96
        value &= 0xffffffffn
    }
    if (bits === 0) return { reason: "zero_prefix" }
    const network = value & (-1n << BigInt(width - bits))
    if (network === 0n) return { reason: "unspecified" }
    return { network, width, bits }
}

function formatIPv6(value: bigint): string {
    const groups = Array.from({ length: 8 }, (_, i) =>
        ((value >> BigInt((7 - i) * 16)) & 0xffffn).toString(16),
    )
    // Compress the first longest run of at least two zero groups.
    let start = -1
    let longest = 1
    let run = 0
    groups.forEach((group, i) => {
        run = group === "0" ? run + 1 : 0
        if (run > longest) {
            longest = run
            start = i + 1 - run
        }
    })
    if (start < 0) return groups.join(":")
    return groups.slice(0, start).join(":") + "::" + groups.slice(start + longest).join(":")
}

export function parseRule(raw: string): { cidr: string } | Invalid {
    const prefix = parsePrefix(trimSpace(raw))
    if ("reason" in prefix) return prefix
    const { network, width, bits } = prefix
    const ip =
        width === 32
            ? [24n, 16n, 8n, 0n].map((shift) => (network >> shift) & 255n).join(".")
            : formatIPv6(network)
    return { cidr: width === bits ? ip : `${ip}/${bits}` }
}

export function entriesCoverIP(entries: readonly Entry[], ip: string): boolean {
    if (ip.includes("/")) return false
    const current = parsePrefix(ip)
    if ("reason" in current) return false
    return entries.some(({ cidr }) => {
        const rule = parsePrefix(trimSpace(cidr))
        if ("reason" in rule || current.width !== rule.width) return false
        return (current.network & (-1n << BigInt(rule.width - rule.bits))) === rule.network
    })
}

type Source = { line: number; raw: string }
type BulkResult = {
    entries: Entry[]
    errors: (Source & Invalid)[]
    skipped: (Source & { first?: number })[]
}

function looksLikeAddress(token: string) {
    if (token.includes(":") && token.includes("%")) return true // IPv6 zone
    return /[.:]/.test(token) && /^[\da-f:./%[\]]+$/i.test(token)
}

function segmentEntries(segment: string, lineNote?: string) {
    const tokens: string[] = []
    let note = lineNote ?? ""
    for (const match of segment.matchAll(/\P{White_Space}+/gu)) {
        const token = match[0]
        // Always validate the first token, even for entirely malformed lines.
        if (tokens.length && lineNote === undefined && !looksLikeAddress(token)) {
            note = trimSpace(segment.slice(match.index))
            break
        }
        tokens.push(token)
    }
    return { tokens, note }
}

export function parseBulkAllowlistInput(
    text: string,
    existing: readonly Entry[],
    maxNoteRunes: number,
): BulkResult {
    const result: BulkResult = { entries: [], errors: [], skipped: [] }
    const known = new Set<string>()
    for (const entry of existing) {
        const parsed = parseRule(entry.cidr)
        if ("cidr" in parsed) known.add(parsed.cidr)
    }
    const seen = new Map<string, number>()
    text.split(/\r?\n/).forEach((source, index) => {
        if (!trimSpace(source)) return
        const line = index + 1
        const hash = source.indexOf("#")
        const lineNote = hash < 0 ? undefined : trimSpace(source.slice(hash + 1))
        const lineIssue = lineNote === undefined ? undefined : noteIssue(lineNote, maxNoteRunes)
        const addresses = hash < 0 ? source : source.slice(0, hash)
        let hasToken = false
        for (const segment of addresses.split(/[,;]/)) {
            const { tokens, note } = segmentEntries(segment, lineNote)
            if (!tokens.length) continue
            hasToken = true
            const issue = lineNote === undefined ? noteIssue(note, maxNoteRunes) : lineIssue
            for (const raw of tokens) {
                const parsed = parseRule(raw)
                if ("reason" in parsed) {
                    result.errors.push({ line, raw, reason: parsed.reason })
                    continue
                }
                if (issue) {
                    result.errors.push({ line, raw, reason: issue })
                    continue
                }
                const { cidr } = parsed
                if (known.has(cidr)) {
                    result.skipped.push({ line, raw })
                } else if (seen.has(cidr)) {
                    result.skipped.push({ line, raw, first: seen.get(cidr) })
                } else {
                    seen.set(cidr, line)
                    result.entries.push({ cidr, note })
                }
            }
        }
        if (!hasToken) result.errors.push({ line, raw: source, reason: "empty" })
    })
    return result
}
