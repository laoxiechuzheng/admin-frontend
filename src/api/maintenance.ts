import { ApiResponseError } from "./api"

export const maintenanceRequestOptions = {
    cache: "no-store",
    redirect: "error",
    // 维护探测本身只读取状态，不触发额外的会话续期 POST。
    refreshSession: false,
} as const

export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type MaintenanceIssue = {
    kind:
        | "sessionExpired"
        | "forbidden"
        | "badGateway"
        | "disconnected"
        | "timeout"
        | "invalid"
        | "http"
        | "storageMaintenance"
        | "rejected"
    detail?: string
}

export function maintenanceIssue(error: unknown): MaintenanceIssue {
    if (error instanceof ApiResponseError) {
        if (
            error.status === 401 ||
            (error.kind === "rejected" && error.message === "ApiErrorUnauthorized")
        ) {
            return { kind: "sessionExpired" }
        }
        if (error.status === 403 || error.message === "ApiErrorForbidden") return { kind: "forbidden" }
        if (error.status === 502) return { kind: "badGateway" }
        if (error.status === 408 || error.status === 504) return { kind: "timeout" }
        if (error.kind === "rejected" && error.message === "ApiErrorStorageMaintenanceRunning") {
            return { kind: "storageMaintenance" }
        }
        return error.kind === "rejected"
            ? { kind: "rejected", detail: error.message }
            : { kind: error.kind }
    }
    return {
        kind:
            error instanceof DOMException && error.name === "TimeoutError"
                ? "timeout"
                : "disconnected",
    }
}

export function mutationOutcomeUnknown(error: unknown): boolean {
    return (
        !(error instanceof ApiResponseError) ||
        error.kind === "invalid" ||
        (error.kind === "http" && (error.status === 408 || (error.status ?? 0) >= 500))
    )
}

export const MAINTENANCE_REQUEST_TIMEOUT_MS = 8_000

export async function withMaintenanceTimeout<T>(
    signal: AbortSignal,
    request: (signal: AbortSignal) => Promise<T>,
    timeoutMs = MAINTENANCE_REQUEST_TIMEOUT_MS,
): Promise<T> {
    signal.throwIfAborted()
    const attempt = new AbortController()
    const timer = setTimeout(
        () => attempt.abort(new DOMException("Request timed out", "TimeoutError")),
        timeoutMs,
    )
    const cancel = () => {
        clearTimeout(timer)
        attempt.abort(signal.reason)
    }
    signal.addEventListener("abort", cancel, { once: true })
    try {
        return await request(attempt.signal)
    } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
        attempt.signal.throwIfAborted()
    }
}
