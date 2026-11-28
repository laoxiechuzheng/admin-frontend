import { ButtonProps } from "@/components/ui/button"
import { copyToClipboard } from "@/lib/utils"
import { forwardRef, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { IconButton } from "./xui/icon-button"

interface CopyButtonProps extends ButtonProps {
    text?: string
    onCopyResult?: (copied: boolean) => void
}

export const CopyButton = forwardRef<HTMLButtonElement, CopyButtonProps>(
    ({ onCopyResult, ...props }, ref) => {
        const { t } = useTranslation()
        const [copy, setCopy] = useState(false)
        const pending = useRef(false)
        const active = useRef(false)
        const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

        useEffect(() => {
            active.current = true
            return () => {
                active.current = false
                clearTimeout(timer.current)
            }
        }, [])

        const switchState = async (text?: string) => {
            if (!text) {
                toast("Warning", {
                    description: t("EmptyText"),
                })
                return
            }

            if (copy || pending.current) return
            if (!onCopyResult) {
                // 保留其他复制入口的既有反馈语义。
                setCopy(true)
                await copyToClipboard(text)
                if (active.current) timer.current = setTimeout(() => setCopy(false), 2_000)
                return
            }

            pending.current = true
            let copied = false
            try {
                // Clipboard API resolve(void) 和降级返回 true 都表示成功。
                copied = (await copyToClipboard(text)) !== false
            } catch {
                // 拒绝写入和降级失败都由调用方提示手动复制。
            } finally {
                pending.current = false
            }
            if (!active.current) return
            onCopyResult(copied)
            if (copied) {
                setCopy(true)
                timer.current = setTimeout(() => setCopy(false), 2_000)
            }
        }

        return (
            <IconButton
                {...props}
                ref={ref}
                variant="ghost"
                size="icon"
                className={`sh-copy size-6 [&_svg]:size-4 ${props.className ?? ""}`}
                aria-label={props["aria-label"] ?? t("Copy")}
                icon={copy ? "check" : "clipboard"}
                onClick={() => switchState(props.text)}
            />
        )
    },
)
