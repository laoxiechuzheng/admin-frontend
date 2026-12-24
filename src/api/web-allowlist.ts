import type { Entry, Reason } from "@/lib/ip-allowlist"

import { ApiResponseError, FetcherMethod, fetcher } from "./api"
import {
    MaintenanceIssue,
    maintenanceIssue,
    maintenanceRequestOptions,
    mutationOutcomeUnknown,
    withMaintenanceTimeout,
} from "./maintenance"

export const webAllowlistPath = "/api/v1/dashboard/web-allowlist"
export type WebAllowlistUpdate = { enabled: boolean; entries: Entry[] }
export type WebAllowlistState = WebAllowlistUpdate & {
    current_ip: string
    current_ip_matched: boolean
    current_ip_allowed: boolean
    via_trusted_proxy: boolean
    max_entries: number
    max_note_runes: number
}

function validState(data: unknown): data is WebAllowlistState {
    if (!data || typeof data !== "object") return false
    const state = data as Partial<WebAllowlistState>
    const positive = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0
    return (
        typeof state.enabled === "boolean" &&
        typeof state.current_ip === "string" &&
        typeof state.current_ip_matched === "boolean" &&
        typeof state.current_ip_allowed === "boolean" &&
        typeof state.via_trusted_proxy === "boolean" &&
        positive(state.max_entries) &&
        positive(state.max_note_runes) &&
        Array.isArray(state.entries) &&
        state.entries.every(
            (entry) =>
                entry &&
                typeof entry.cidr === "string" &&
                (entry.note === undefined || typeof entry.note === "string"),
        )
    )
}

function request(signal: AbortSignal, update?: WebAllowlistUpdate) {
    return withMaintenanceTimeout(signal, async (attempt) => {
        const data = await fetcher<unknown>(
            update ? FetcherMethod.PUT : FetcherMethod.GET,
            webAllowlistPath,
            update,
            { ...maintenanceRequestOptions, signal: attempt, expectedStatus: 200 },
        )
        if (!validState(data)) throw new ApiResponseError("invalid", "invalid allowlist response")
        return data
    })
}

export const getWebAllowlist = (signal: AbortSignal) => request(signal)
export const updateWebAllowlist = (update: WebAllowlistUpdate, signal: AbortSignal) =>
    request(signal, {
        enabled: update.enabled,
        entries: update.entries.map(({ cidr, note }) => ({ cidr, note })),
    })

const codes = {
    ApiErrorWebAllowlistBadRequest: "badRequest",
    ApiErrorWebAllowlistTooManyEntries: "tooMany",
    ApiErrorWebAllowlistEmpty: "empty",
    ApiErrorWebAllowlistCurrentIPUnavailable: "currentIpUnavailable",
    ApiErrorWebAllowlistCurrentIPNotIncluded: "currentIpNotIncluded",
    ApiErrorWebAllowlistSaveFailed: "saveFailed",
} as const
const reasons: Reason[] = [
    "empty",
    "malformed",
    "unspecified",
    "zero_prefix",
    "mapped_prefix",
    "note_too_long",
    "note_control_char",
]
export type AllowlistError =
    | { kind: (typeof codes)[keyof typeof codes] }
    | { kind: "invalidEntry"; index: number; reason: Reason }
    | { kind: "duplicateEntry"; index: number; first: number }
    | { kind: "maintenance" | "unknown"; issue: MaintenanceIssue }

export function parseWebAllowlistError(error: unknown): AllowlistError {
    const issue = maintenanceIssue(error)
    if (mutationOutcomeUnknown(error)) return { kind: "unknown", issue }
    if (issue.kind === "rejected" && issue.detail) {
        const code = issue.detail
        if (Object.prototype.hasOwnProperty.call(codes, code))
            return { kind: codes[code as keyof typeof codes] }
        const invalid = /^ApiErrorWebAllowlistInvalidEntry:(\d+):([^:]+)$/.exec(code)
        if (invalid)
            return {
                kind: "invalidEntry",
                index: Number(invalid[1]),
                reason: reasons.find((reason) => reason === invalid[2]) ?? "malformed",
            }
        const duplicate = /^ApiErrorWebAllowlistDuplicateEntry:(\d+):(\d+)$/.exec(code)
        if (duplicate)
            return {
                kind: "duplicateEntry",
                index: Number(duplicate[1]),
                first: Number(duplicate[2]),
            }
    }
    return { kind: "maintenance", issue }
}
