import { Button, ButtonProps } from "@/components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useAuth } from "@/hooks/useAuth"
import useSettings from "@/hooks/useSetting"
import { copyToClipboard } from "@/lib/utils"
import "@/styles/forms.css"
import { ModelProfile, ModelSetting } from "@/types"
import i18next from "i18next"
import { Check, Copy, Download } from "lucide-react"
import { forwardRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

enum OSTypes {
    Linux = 1,
    macOS,
    Windows,
}

type InstallCommandsMenuProps = ButtonProps & {
    uuid?: string
    iconOnly?: boolean
    menuItem?: boolean
}

export const InstallCommandsMenu = forwardRef<HTMLButtonElement, InstallCommandsMenuProps>(
    ({ uuid, iconOnly = false, menuItem = false, ...props }, ref) => {
        const [copy, setCopy] = useState(false)
        const { data: settings } = useSettings()
        const { profile } = useAuth()

        const { t } = useTranslation()

        const switchState = async (type: number) => {
            if (!copy) {
                try {
                    setCopy(true)
                    if (!profile) throw new Error("Profile is not found.")
                    if (!settings?.config) throw new Error("Settings is not found.")
                    await copyToClipboard(
                        generateCommand(type, settings!.config, profile, uuid) || "",
                    )
                } catch (e: Error | any) {
                    console.error(e)
                    toast(t("Error"), {
                        description: e.message,
                    })
                } finally {
                    setTimeout(() => {
                        setCopy(false)
                    }, 2 * 1000)
                }
            }
        }

        const label = t("InstallCommands")
        const commands = [
            ["Linux", OSTypes.Linux],
            ["macOS", OSTypes.macOS],
            ["Windows", OSTypes.Windows],
        ] as const
        const items = commands.map(([name, type]) => (
            <DropdownMenuItem key={name} className="nezha-copy" onSelect={() => void switchState(type)}>
                {name}
            </DropdownMenuItem>
        ))

        if (menuItem) {
            return (
                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                        {copy ? <Check /> : <Copy />}
                        {label}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="fs-install-menu">
                        {items}
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            )
        }

        const CommandIcon = copy ? Check : iconOnly ? Download : Copy
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button ref={ref} title={label} size={iconOnly ? "icon" : undefined} {...props}>
                        <CommandIcon className="h-4 w-4" />
                        {!iconOnly && <span>{label}</span>}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="fs-install-menu">{items}</DropdownMenuContent>
            </DropdownMenu>
        )
    },
)

const generateCommand = (
    type: number,
    { install_host, tls }: ModelSetting,
    { agent_secret }: ModelProfile,
    uuid?: string,
) => {
    if (!install_host) throw new Error(i18next.t("Results.InstallHostRequired"))

    if (!agent_secret) throw new Error(i18next.t("Results.AgentSecretRequired"))

    const envParts = [
        `NZ_SERVER=${install_host}`,
        `NZ_TLS=${tls || false}`,
        `NZ_CLIENT_SECRET=${agent_secret}`,
    ]
    if (uuid) envParts.push(`NZ_UUID=${uuid}`)
    const env = envParts.join(" ")

    const envWinParts = [
        `$env:NZ_SERVER="${install_host}";`,
        `$env:NZ_TLS="${tls || false}";`,
        `$env:NZ_CLIENT_SECRET="${agent_secret}";`,
    ]
    if (uuid) envWinParts.push(`$env:NZ_UUID="${uuid}";`)
    const env_win = envWinParts.join("")

    switch (type) {
        case OSTypes.Linux:
        case OSTypes.macOS: {
            return `curl -L https://raw.githubusercontent.com/laoxiechuzheng/agent/main/script/install.sh -o agent.sh && chmod +x agent.sh && env ${env} ./agent.sh`
        }
        case OSTypes.Windows: {
            return `${env_win} [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Ssl3 -bor [Net.SecurityProtocolType]::Tls -bor [Net.SecurityProtocolType]::Tls11 -bor [Net.SecurityProtocolType]::Tls12;set-ExecutionPolicy RemoteSigned;Invoke-WebRequest https://raw.githubusercontent.com/laoxiechuzheng/agent/main/script/install.ps1 -OutFile C:\\install.ps1;powershell.exe C:\\install.ps1`
        }
        default: {
            throw new Error(`Unknown OS: ${type}`)
        }
    }
}
