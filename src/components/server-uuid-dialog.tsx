import {
    MaintenanceIssue,
    maintenanceIssue,
    mutationOutcomeUnknown,
    withMaintenanceTimeout,
} from "@/api/maintenance"
import { ServerUUIDBinding, getServerUUID, replaceServerUUID } from "@/api/server"
import { CopyButton } from "@/components/copy-button"
import {
    MaintenanceDialogContent,
    MaintenanceDialogFooter,
    MaintenanceIssueText,
    maintenanceButtonClass,
    useMaintenanceRequest,
} from "@/components/maintenance-dialog"
import { MonoCell } from "@/components/page"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogDescription,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ModelServer } from "@/types"
import { Fingerprint } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

type UUIDState =
    | { phase: "loading" }
    | { phase: "ready" | "saving"; binding: ServerUUIDBinding }
    | { phase: "error"; issue: MaintenanceIssue; saving?: "rejected" | "unknown" }

export function ServerUUIDDialog({
    server,
    open,
    onClose,
    onRestoreFocus,
}: {
    server: Pick<ModelServer, "id" | "name">
    open: boolean
    onClose: () => void
    onRestoreFocus: () => void
}) {
    const { t } = useTranslation()
    const [state, setState] = useState<UUIDState>({ phase: "loading" })
    const { start, cancel } = useMaintenanceRequest()
    const saving = useRef(false)
    const safeButton = useRef<HTMLButtonElement>(null)
    const id = server.id

    const load = useCallback(async () => {
        const signal = start()
        setState({ phase: "loading" })
        try {
            const binding = await withMaintenanceTimeout(signal, (signal) =>
                getServerUUID(id, signal),
            )
            if (!signal.aborted) setState({ phase: "ready", binding })
        } catch (error) {
            if (!signal.aborted) setState({ phase: "error", issue: maintenanceIssue(error) })
        }
    }, [id, start])

    useEffect(() => {
        if (open) void load()
        return cancel
    }, [open, load, cancel])

    async function save() {
        if (!open || state.phase !== "ready" || state.binding.pending_restart || saving.current)
            return
        const { binding } = state
        saving.current = true
        const signal = start()
        safeButton.current?.focus({ preventScroll: true })
        setState({ phase: "saving", binding })
        try {
            const updated = await withMaintenanceTimeout(signal, (signal) =>
                replaceServerUUID(id, binding.uuid, signal),
            )
            if (!signal.aborted) setState({ phase: "ready", binding: updated })
        } catch (error) {
            if (!signal.aborted) {
                setState({
                    phase: "error",
                    issue: maintenanceIssue(error),
                    saving: mutationOutcomeUnknown(error) ? "unknown" : "rejected",
                })
            }
        } finally {
            saving.current = false
        }
    }

    const binding = state.phase === "ready" || state.phase === "saving" ? state.binding : undefined
    const pending = binding?.pending_restart
    const canRetry =
        state.phase === "error" &&
        state.issue.kind !== "sessionExpired" &&
        state.issue.kind !== "forbidden"
    return (
        <AlertDialog
            open={open}
            onOpenChange={(next) => {
                if (!next && !saving.current) {
                    cancel()
                    onClose()
                }
            }}
        >
            <MaintenanceDialogContent
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    onRestoreFocus()
                }}
            >
                <AlertDialogHeader>
                    <span className="sh-confirm-icon" aria-hidden="true">
                        <Fingerprint className="size-5" />
                    </span>
                    <AlertDialogTitle>
                        {t("v2Pages.maintenance.uuid.title", { name: server.name, id })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {t("v2Pages.maintenance.uuid.description")}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="grid min-w-0 gap-2.5">
                    {binding && (
                        <>
                            <UUIDValue
                                key={binding.active_uuid}
                                label={t(
                                    pending
                                        ? "v2Pages.maintenance.uuid.active"
                                        : "v2Pages.maintenance.uuid.current",
                                )}
                                value={binding.active_uuid}
                            />
                            {pending && (
                                <UUIDValue
                                    key={binding.uuid}
                                    label={t("v2Pages.maintenance.uuid.saved")}
                                    value={binding.uuid}
                                />
                            )}
                        </>
                    )}
                    {pending && (
                        <div role="status" className="space-y-2 text-[13px] text-muted-foreground">
                            <Badge variant="warning">{t("v2Pages.maintenance.uuid.pending")}</Badge>
                            <p>{t("v2Pages.maintenance.uuid.pendingHelp")}</p>
                        </div>
                    )}
                    {state.phase === "loading" && (
                        <p role="status" className="text-[13px] text-muted-foreground">
                            {t("v2Pages.maintenance.uuid.loading")}
                        </p>
                    )}
                    {state.phase === "saving" && (
                        <p role="status" className="text-[13px] text-muted-foreground">
                            {t("v2Pages.maintenance.uuid.saving")}
                        </p>
                    )}
                    {state.phase === "error" && (
                        <div
                            role="alert"
                            className="space-y-1 rounded-xl border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger"
                        >
                            <p className="font-medium">
                                {t(`v2Pages.maintenance.uuid.${state.saving ?? "readError"}`)}
                            </p>
                            <p>
                                <MaintenanceIssueText issue={state.issue} />
                            </p>
                        </div>
                    )}
                </div>
                <MaintenanceDialogFooter>
                    <AlertDialogCancel
                        ref={safeButton}
                        className={maintenanceButtonClass}
                        onClick={(event) => {
                            if (saving.current) event.preventDefault()
                        }}
                        aria-disabled={state.phase === "saving" || undefined}
                    >
                        {t(pending || state.phase === "error" ? "Close" : "Cancel")}
                    </AlertDialogCancel>
                    {!pending && state.phase !== "error" && (
                        <Button
                            type="button"
                            variant="destructive"
                            className={maintenanceButtonClass}
                            disabled={state.phase !== "ready"}
                            onClick={save}
                        >
                            {t("v2Pages.maintenance.uuid.generate")}
                        </Button>
                    )}
                    {canRetry && (
                        <Button
                            type="button"
                            variant="outline"
                            className={maintenanceButtonClass}
                            onClick={load}
                        >
                            {t("v2Pages.maintenance.uuid.readAgain")}
                        </Button>
                    )}
                </MaintenanceDialogFooter>
            </MaintenanceDialogContent>
        </AlertDialog>
    )
}

function UUIDValue({ label, value }: { label: string; value: string }) {
    const { t } = useTranslation()
    const [copyFailed, setCopyFailed] = useState(false)
    return (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2">
            <div className="min-w-0 space-y-0.5">
                <p className="text-xs text-muted-foreground">{label}</p>
                <MonoCell className="block wrap-anywhere select-all">{value}</MonoCell>
            </div>
            <CopyButton
                type="button"
                text={value}
                aria-label={t("v2Pages.maintenance.uuid.copy", { label })}
                className="opacity-100! max-md:size-11!"
                onCopyResult={(copied) => setCopyFailed(!copied)}
            />
            {copyFailed && (
                <p role="alert" className="col-span-2 text-xs text-danger">
                    {t("v2Pages.maintenance.uuid.copyFailed")}
                </p>
            )}
        </div>
    )
}
