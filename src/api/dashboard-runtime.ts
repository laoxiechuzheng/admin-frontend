import { ApiResponseError, FetcherMethod, fetcher } from "./api"
import {
    MAINTENANCE_REQUEST_TIMEOUT_MS,
    MaintenanceIssue,
    maintenanceIssue,
    maintenanceRequestOptions,
    uuidPattern,
    withMaintenanceTimeout,
} from "./maintenance"

export interface DashboardRuntime {
    instance_id: string
    restart_supported: boolean
    restarting: boolean
}

function readRuntime(data: DashboardRuntime): DashboardRuntime {
    if (
        !data ||
        typeof data.instance_id !== "string" ||
        !uuidPattern.test(data.instance_id) ||
        typeof data.restart_supported !== "boolean" ||
        typeof data.restarting !== "boolean"
    ) {
        throw new ApiResponseError("invalid", "invalid dashboard runtime")
    }
    return data
}

export async function getDashboardRuntime(signal: AbortSignal): Promise<DashboardRuntime> {
    return readRuntime(
        await fetcher<DashboardRuntime>(FetcherMethod.GET, "/api/v1/dashboard/runtime", undefined, {
            ...maintenanceRequestOptions,
            signal,
            expectedStatus: 200,
        }),
    )
}

export async function restartDashboard(
    instanceID: string,
    signal: AbortSignal,
): Promise<DashboardRuntime> {
    const runtime = readRuntime(
        await fetcher<DashboardRuntime>(
            FetcherMethod.POST,
            "/api/v1/dashboard/restart",
            { confirm: true, expected_instance_id: instanceID },
            { ...maintenanceRequestOptions, signal, expectedStatus: 202 },
        ),
    )
    if (
        runtime.instance_id.toLowerCase() !== instanceID.toLowerCase() ||
        !runtime.restart_supported ||
        !runtime.restarting
    ) {
        throw new ApiResponseError("invalid", "unexpected restart acknowledgement")
    }
    return runtime
}

export const RESTART_CONFIRMATION_MS = 60_000
export const RESTART_POLL_INTERVAL_MS = 1_500

export type RestartObservation =
    MaintenanceIssue | { kind: "sameInstance" } | { kind: "startingInstance" }

export type RestartVerification =
    | { kind: "recovered" }
    | { kind: "accessLost"; issue: MaintenanceIssue }
    | { kind: "timedOut"; last?: RestartObservation }

function waitForProbe(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted()
        const cancel = () => {
            clearTimeout(timer)
            reject(signal.reason)
        }
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", cancel)
            resolve()
        }, ms)
        signal.addEventListener("abort", cancel, { once: true })
    })
}

export async function verifyDashboardRestart(
    previousInstanceID: string,
    signal: AbortSignal,
    onObservation: (observation: RestartObservation) => void,
): Promise<RestartVerification> {
    const deadline = performance.now() + RESTART_CONFIRMATION_MS
    let last: RestartObservation | undefined
    while (performance.now() < deadline) {
        try {
            const runtime = await withMaintenanceTimeout(
                signal,
                getDashboardRuntime,
                Math.min(MAINTENANCE_REQUEST_TIMEOUT_MS, deadline - performance.now()),
            )
            if (performance.now() >= deadline) break
            const sameInstance = runtime.instance_id.toLowerCase() === previousInstanceID.toLowerCase()
            if (!sameInstance && !runtime.restarting) return { kind: "recovered" }
            last = { kind: sameInstance ? "sameInstance" : "startingInstance" }
        } catch (error) {
            signal.throwIfAborted()
            const issue = maintenanceIssue(error)
            if (issue.kind === "sessionExpired" || issue.kind === "forbidden") {
                return { kind: "accessLost", issue }
            }
            last = issue
        }
        if (last) onObservation(last)
        const remaining = deadline - performance.now()
        if (remaining > 0) await waitForProbe(Math.min(RESTART_POLL_INTERVAL_MS, remaining), signal)
    }
    return { kind: "timedOut", last }
}
