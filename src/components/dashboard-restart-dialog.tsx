import {
    DashboardRuntime,
    RestartObservation,
    RestartVerification,
    getDashboardRuntime,
    restartDashboard,
    verifyDashboardRestart,
} from "@/api/dashboard-runtime"
import {
    MaintenanceIssue,
    maintenanceIssue,
    mutationOutcomeUnknown,
    withMaintenanceTimeout,
} from "@/api/maintenance"
import {
    MaintenanceDialogContent,
    MaintenanceDialogFooter,
    MaintenanceIssueText,
    maintenanceButtonClass,
    useMaintenanceRequest,
} from "@/components/maintenance-dialog"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogDescription,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { RotateCw } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"

type RestartState =
    | { phase: "loading" | "submitting" }
    | { phase: "ready"; runtime: DashboardRuntime }
    | { phase: "readError" | "rejected"; issue: MaintenanceIssue }
    | { phase: "verifying"; receiptIssue?: MaintenanceIssue; observation?: RestartObservation }
    | { phase: "finished"; receiptIssue?: MaintenanceIssue; result: RestartVerification }

export function DashboardRestartDialog() {
    const { t } = useTranslation()
    const { start, cancel } = useMaintenanceRequest()
    const [open, setOpen] = useState(false)
    const [state, setState] = useState<RestartState>({ phase: "loading" })
    const submitting = useRef(false)
    const safeButton = useRef<HTMLButtonElement>(null)

    async function load() {
        const signal = start()
        setState({ phase: "loading" })
        try {
            const runtime = await withMaintenanceTimeout(signal, getDashboardRuntime)
            if (!signal.aborted) setState({ phase: "ready", runtime })
        } catch (error) {
            if (!signal.aborted) setState({ phase: "readError", issue: maintenanceIssue(error) })
        }
    }

    async function restart() {
        if (
            !open ||
            state.phase !== "ready" ||
            !state.runtime.restart_supported ||
            state.runtime.restarting ||
            submitting.current
        )
            return
        const { instance_id: instanceID } = state.runtime
        submitting.current = true
        safeButton.current?.focus({ preventScroll: true })
        const signal = start()
        setState({ phase: "submitting" })
        let receiptIssue: MaintenanceIssue | undefined
        try {
            await withMaintenanceTimeout(signal, (signal) => restartDashboard(instanceID, signal))
        } catch (error) {
            if (signal.aborted) return
            const issue = maintenanceIssue(error)
            if (!mutationOutcomeUnknown(error)) {
                setState({ phase: "rejected", issue })
                return
            }
            receiptIssue = issue
        } finally {
            submitting.current = false
        }
        if (signal.aborted) return
        setState({ phase: "verifying", receiptIssue })
        try {
            const result = await verifyDashboardRestart(instanceID, signal, (observation) => {
                setState({ phase: "verifying", receiptIssue, observation })
            })
            if (!signal.aborted) setState({ phase: "finished", receiptIssue, result })
        } catch (error) {
            if (!signal.aborted) {
                setState({
                    phase: "finished",
                    receiptIssue,
                    result: { kind: "timedOut", last: maintenanceIssue(error) },
                })
            }
        }
    }

    const recheck =
        ((state.phase === "readError" || state.phase === "rejected") &&
            state.issue.kind !== "sessionExpired" &&
            state.issue.kind !== "forbidden") ||
        (state.phase === "ready" && state.runtime.restart_supported && state.runtime.restarting)
    const canConfirm =
        state.phase === "ready" && state.runtime.restart_supported && !state.runtime.restarting
    const checking = state.phase === "verifying"
    return (
        <AlertDialog
            open={open}
            onOpenChange={(next) => {
                if (!next && submitting.current) return
                setOpen(next)
                if (next) void load()
                else cancel()
            }}
        >
            <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" className={maintenanceButtonClass}>
                    <RotateCw aria-hidden="true" />
                    {t("v2Pages.maintenance.restart.entry")}
                </Button>
            </AlertDialogTrigger>
            <MaintenanceDialogContent>
                <AlertDialogHeader>
                    <span className="sh-confirm-icon" aria-hidden="true">
                        <RotateCw className="size-5" />
                    </span>
                    <AlertDialogTitle>{t("v2Pages.maintenance.restart.action")}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("v2Pages.maintenance.restart.description")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <RestartFeedback state={state} />
                <MaintenanceDialogFooter>
                    <AlertDialogCancel
                        ref={safeButton}
                        className={maintenanceButtonClass}
                        onClick={(event) => {
                            if (submitting.current) event.preventDefault()
                        }}
                        aria-disabled={state.phase === "submitting" || undefined}
                    >
                        {t(
                            checking
                                ? "v2Pages.maintenance.restart.stopChecking"
                                : canConfirm ||
                                    state.phase === "loading" ||
                                    state.phase === "submitting"
                                  ? "Cancel"
                                  : "Close",
                        )}
                    </AlertDialogCancel>
                    {(state.phase === "loading" ||
                        state.phase === "ready" ||
                        state.phase === "submitting") &&
                        !recheck && (
                            <Button
                                type="button"
                                variant="destructive"
                                className={maintenanceButtonClass}
                                disabled={!canConfirm}
                                onClick={restart}
                            >
                                {t("v2Pages.maintenance.restart.action")}
                            </Button>
                        )}
                    {recheck && (
                        <Button
                            type="button"
                            variant="outline"
                            className={maintenanceButtonClass}
                            onClick={load}
                        >
                            {t("v2Pages.maintenance.restart.readAgain")}
                        </Button>
                    )}
                </MaintenanceDialogFooter>
            </MaintenanceDialogContent>
        </AlertDialog>
    )
}

function RestartFeedback({ state }: { state: RestartState }) {
    const { t } = useTranslation()
    if (state.phase === "ready" && state.runtime.restart_supported && !state.runtime.restarting)
        return null

    if (state.phase === "loading" || state.phase === "submitting") {
        return (
            <p role="status" className="text-[13px] text-muted-foreground">
                {t(`v2Pages.maintenance.restart.${state.phase}`)}
            </p>
        )
    }
    if (state.phase === "ready") {
        return (
            <p
                role="status"
                className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-[13px] text-warning"
            >
                {t(
                    state.runtime.restart_supported
                        ? "v2Pages.maintenance.restart.alreadyRestarting"
                        : "v2Pages.maintenance.restart.unsupported",
                )}
            </p>
        )
    }
    if (state.phase === "readError" || state.phase === "rejected") {
        return (
            <div
                role="alert"
                className="space-y-1 rounded-xl border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger"
            >
                <p className="font-medium">{t(`v2Pages.maintenance.restart.${state.phase}`)}</p>
                <p>
                    <MaintenanceIssueText issue={state.issue} />
                </p>
            </div>
        )
    }
    if (state.phase === "verifying") {
        return (
            <div
                role="status"
                className="space-y-2 rounded-xl border bg-muted/40 p-3 text-[13px] text-muted-foreground"
            >
                <p className="font-medium text-foreground">
                    {t("v2Pages.maintenance.restart.reconnecting")}
                </p>
                <p>
                    {t(
                        state.receiptIssue
                            ? "v2Pages.maintenance.restart.receiptLost"
                            : "v2Pages.maintenance.restart.accepted",
                    )}
                </p>
                {state.receiptIssue && (
                    <p>
                        <MaintenanceIssueText issue={state.receiptIssue} />
                    </p>
                )}
                {state.observation && (
                    <p>
                        <RestartObservationText observation={state.observation} />
                    </p>
                )}
            </div>
        )
    }
    if (state.phase === "finished") {
        const { result, receiptIssue } = state
        if (result.kind === "recovered") {
            return (
                <div
                    role="status"
                    className="space-y-1 rounded-xl border border-success/30 bg-success/10 p-3 text-[13px] text-success"
                >
                    <p className="font-medium">{t("v2Pages.maintenance.restart.recovered")}</p>
                    <p>
                        {t(
                            receiptIssue
                                ? "v2Pages.maintenance.restart.recoveredWithoutReceipt"
                                : "v2Pages.maintenance.restart.recoveredHelp",
                        )}
                    </p>
                </div>
            )
        }
        return (
            <div
                role="alert"
                className="space-y-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-[13px] text-warning"
            >
                <p className="font-medium">{t("v2Pages.maintenance.restart.unconfirmed")}</p>
                {result.kind === "accessLost" ? (
                    <p>
                        <MaintenanceIssueText issue={result.issue} />
                    </p>
                ) : (
                    <>
                        <p>{t("v2Pages.maintenance.restart.confirmationTimeout")}</p>
                        {result.last && (
                            <p>
                                <RestartObservationText observation={result.last} />
                            </p>
                        )}
                    </>
                )}
                {receiptIssue && (
                    <>
                        <p>{t("v2Pages.maintenance.restart.receiptLost")}</p>
                        <p>
                            <MaintenanceIssueText issue={receiptIssue} />
                        </p>
                    </>
                )}
            </div>
        )
    }
}

function RestartObservationText({ observation }: { observation: RestartObservation }) {
    const { t } = useTranslation()
    if (!(observation.kind === "sameInstance" || observation.kind === "startingInstance")) {
        return <MaintenanceIssueText issue={observation} />
    }
    return <>{t(`v2Pages.maintenance.restart.${observation.kind}`)}</>
}
