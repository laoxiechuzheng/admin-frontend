import { MaintenanceIssue } from "@/api/maintenance"
import { AlertDialogContent, AlertDialogFooter } from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { ComponentProps, useCallback, useEffect, useRef } from "react"
import { useTranslation } from "react-i18next"

export const maintenanceButtonClass = "max-md:min-h-11 max-md:w-full"

export function MaintenanceDialogContent({
    className,
    ...props
}: ComponentProps<typeof AlertDialogContent>) {
    return (
        <AlertDialogContent
            className={cn("max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere", className)}
            {...props}
        />
    )
}

export function MaintenanceDialogFooter({ children }: ComponentProps<typeof AlertDialogFooter>) {
    return <AlertDialogFooter className="max-md:flex-col-reverse">{children}</AlertDialogFooter>
}

export function MaintenanceIssueText({ issue }: { issue: MaintenanceIssue }) {
    const { t } = useTranslation()
    return (
        <>
            {t(`v2Pages.maintenance.issues.${issue.kind}`)}
            {issue.detail && (
                <span className="mt-1 block text-muted-foreground">{issue.detail}</span>
            )}
        </>
    )
}

export function useMaintenanceRequest() {
    const controller = useRef<AbortController>(null)
    const cancel = useCallback(() => controller.current?.abort(), [])
    const start = useCallback(() => {
        cancel()
        controller.current = new AbortController()
        return controller.current.signal
    }, [cancel])
    useEffect(() => cancel, [cancel])
    return { start, cancel }
}
