import { MaintenanceIssue, maintenanceIssue } from "@/api/maintenance"
import {
    AllowlistError,
    WebAllowlistState,
    WebAllowlistUpdate,
    getWebAllowlist,
    parseWebAllowlistError,
    updateWebAllowlist,
    webAllowlistPath,
} from "@/api/web-allowlist"
import {
    Entry,
    entriesCoverIP,
    noteIssue,
    parseBulkAllowlistInput,
    parseRule,
    trimSpace,
} from "@/lib/ip-allowlist"
import { selectableTableFeatures } from "@/lib/table"
import { cn } from "@/lib/utils"
import { CopyValue, PageErrorNotice, mobileColumns } from "@/routes/lumen-page-parts"
import { ColumnDef, useTable } from "@tanstack/react-table"
import {
    AlertTriangle,
    Check,
    Info,
    LoaderCircle,
    Plus,
    RotateCw,
    Search,
    ShieldCheck,
    ShieldOff,
    Trash2,
    Upload,
    X,
} from "lucide-react"
import { ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import useSWR, { SWRConfig } from "swr"

import { DataTable } from "./data-table"
import {
    MaintenanceDialogContent,
    MaintenanceDialogFooter,
    MaintenanceIssueText,
    maintenanceButtonClass,
    useMaintenanceRequest,
} from "./maintenance-dialog"
import { EmptyState, Panel, Toolbar } from "./page"
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogDescription,
    AlertDialogHeader,
    AlertDialogTitle,
} from "./ui/alert-dialog"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "./ui/dialog"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import { Skeleton } from "./ui/skeleton"
import { Switch } from "./ui/switch"
import { Textarea } from "./ui/textarea"

type DraftEntry = Required<Entry> & { uid: string }
type Draft = { enabled: boolean; entries: DraftEntry[] }
type ChangeCount = { added: number; removed: number; edited: number }
type Confirm = "enable" | "tighten" | "disable" | "discard"
type Lock = "empty" | "unavailable" | "notIncluded"
type Result =
    | { kind: "rejected"; error: AllowlistError; uids: string[] }
    | { kind: "unknown"; issue: MaintenanceIssue; submitted: WebAllowlistUpdate }
    | { kind: "reloadedSame" | "reloadedDiff" }

let fallbackId = 0
function newEntry({ cidr, note = "" }: Entry): DraftEntry {
    return { cidr, note, uid: globalThis.crypto?.randomUUID?.() ?? String(++fallbackId) }
}

function normalized({ enabled, entries }: WebAllowlistUpdate): WebAllowlistUpdate {
    return {
        enabled,
        entries: entries.map(({ cidr, note }) => ({ cidr, note: trimSpace(note ?? "") })),
    }
}

function sameConfig(a: WebAllowlistUpdate, b: WebAllowlistUpdate) {
    return JSON.stringify(normalized(a)) === JSON.stringify(normalized(b))
}

function useLabels() {
    return useTranslation(undefined, { keyPrefix: "v2Pages.allowlist" }).t
}

function focusTarget(id: string, focus = true, block: ScrollLogicalPosition = "center") {
    requestAnimationFrame(() => {
        const el = document.getElementById(id)
        if (focus) el?.focus({ preventScroll: true })
        el?.scrollIntoView?.({ block })
    })
}

const warningBox =
    "flex flex-wrap items-start gap-3 rounded-2xl border p-4 text-[13px] leading-5 wrap-anywhere"
const dangerBox = warningBox + " border-danger/30 bg-danger/10 text-danger"

function AllowlistScope() {
    const t = useLabels()
    return (
        <aside className="pg-al-scope rounded-2xl border bg-muted/40 px-5 py-4 text-[13px] leading-5 text-muted-foreground max-md:px-4">
            <div className="flex items-center gap-2 font-medium text-foreground">
                <Info className="size-4 text-primary" />
                {t("scope.title")}
            </div>
            <ul className="mt-2 grid gap-1 lg:grid-cols-2 lg:gap-x-8">
                {["web", "agent", "instant", "exact", "recovery"].map((key) => (
                    <li
                        key={key}
                        className={cn(
                            key === "agent" && "font-medium text-foreground",
                            key === "recovery" && "lg:col-span-2",
                        )}
                    >
                        {t("scope." + key)
                            .split(/(8008|\/32|\/128|data\/config\.yaml|web_allowlist)/)
                            .map((part, i) =>
                                i % 2 ? (
                                    <code key={i} className="font-mono text-xs text-foreground">
                                        {part}
                                    </code>
                                ) : (
                                    part
                                ),
                            )}
                    </li>
                ))}
            </ul>
        </aside>
    )
}

function Address({ value }: { value: string }) {
    const t = useLabels()
    // CopyValue has no label prop. Keep the shared control and qualify its accessible name here.
    return (
        <div
            className="min-w-0 max-w-full font-mono"
            ref={(node) => {
                node?.querySelector("button")?.setAttribute(
                    "aria-label",
                    t("table.copy", { cidr: value }),
                )
            }}
        >
            <CopyValue value={value} />
        </div>
    )
}

function AllowlistStatus({
    saved,
    draft,
    dirty,
    ip,
    covered,
    addCurrent,
    toggle,
}: {
    saved: WebAllowlistState
    draft: Draft
    dirty: boolean
    ip: string
    covered: boolean
    addCurrent: ReactNode
    toggle: (value: boolean) => void
}) {
    const t = useLabels()
    const count = draft.entries.length
    const max = saved.max_entries
    const help = t(saved.via_trusted_proxy ? "connection.viaProxyHelp" : "connection.directHelp")
    return (
        <Panel className="pg-al-status grid lg:grid-cols-2">
            <section className="min-w-0 space-y-2 px-5 py-4 text-xs text-muted-foreground max-md:px-4">
                <h2 className="font-semibold">{t("status.title")}</h2>
                <div className="flex flex-wrap items-center gap-2">
                    <Switch id="al-enabled" checked={draft.enabled} onCheckedChange={toggle} />
                    <Label htmlFor="al-enabled" className="text-sm font-semibold text-foreground">
                        {t("status.enabledSwitch")}
                    </Label>
                    <div className="ml-auto flex items-center gap-2 max-sm:basis-full">
                        {t("status.savedLabel")}
                        {saved.enabled ? (
                            <Badge variant="success">
                                <ShieldCheck className="size-3.5" />
                                {t("status.savedEnabled")}
                            </Badge>
                        ) : (
                            <Badge variant="neutral">
                                <ShieldOff className="size-3.5" />
                                {t("status.savedDisabled")}
                            </Badge>
                        )}
                    </div>
                </div>
                {draft.enabled !== saved.enabled && (
                    <div className="text-warning">
                        {t(draft.enabled ? "status.pendingEnable" : "status.pendingDisable")}
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                    {t("status.rules")}
                    <span
                        className={cn(
                            "num font-mono text-[13px]",
                            count >= max
                                ? "text-danger"
                                : count >= max * 0.9
                                  ? "text-warning"
                                  : "text-foreground",
                        )}
                    >
                        {t("status.rulesValue", { count, max })}
                    </span>
                    {dirty && (
                        <div className="pg-unsaved">
                            <span />
                            {t("status.unsaved")}
                        </div>
                    )}
                </div>
                {!saved.enabled && saved.entries.length > 0 && (
                    <div>{t("status.disabledWithRules")}</div>
                )}
            </section>
            <section className="min-w-0 space-y-2 border-t px-5 py-4 text-xs text-muted-foreground max-md:px-4 lg:border-t-0 lg:border-l">
                <h2 className="font-semibold">{t("connection.title")}</h2>
                <div>{t("connection.currentIp")}</div>
                <div className="flex flex-wrap items-center gap-2 text-foreground">
                    {ip ? <Address value={ip} /> : "—"}
                    <Badge
                        title={help}
                        aria-describedby="al-source"
                        variant={saved.via_trusted_proxy ? "secondary" : "outline"}
                    >
                        {t(saved.via_trusted_proxy ? "connection.viaProxy" : "connection.direct")}
                    </Badge>
                    <span className="sr-only" id="al-source">
                        {help}
                    </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Badge
                        className="h-auto min-h-[22px] leading-4 whitespace-normal"
                        variant={
                            !ip
                                ? "destructive"
                                : covered
                                  ? "success"
                                  : draft.enabled
                                    ? "destructive"
                                    : "warning"
                        }
                    >
                        {covered ? (
                            <Check className="size-3.5 shrink-0" />
                        ) : (
                            <AlertTriangle className="size-3.5 shrink-0" />
                        )}
                        {t(
                            !ip
                                ? "connection.unavailable"
                                : covered
                                  ? "connection.covered"
                                  : draft.enabled
                                    ? "connection.notCoveredBlocking"
                                    : "connection.notCovered",
                        )}
                    </Badge>
                    {addCurrent}
                </div>
            </section>
        </Panel>
    )
}

function AllowlistLockAlert({ lock, ip, action }: { lock: Lock; ip: string; action: ReactNode }) {
    const t = useLabels()
    return (
        <div id="al-lock" role="alert" tabIndex={-1} className={cn("pg-al-lock", dangerBox)}>
            <AlertTriangle className="size-5 shrink-0" />
            <div className="min-w-0 flex-1 font-medium">{t("lock." + lock, { ip })}</div>
            {action}
        </div>
    )
}

type Limits = Pick<WebAllowlistState, "max_entries" | "max_note_runes">
function AllowlistAddRow({
    entries,
    limits,
    append,
    locate,
    openImport,
    loading,
}: {
    entries: DraftEntry[]
    limits: Limits
    append: (items: Entry[]) => void
    locate: (uid: string) => void
    openImport: (text: string) => void
    loading?: boolean
}) {
    const t = useLabels()
    const [raw, setRaw] = useState("")
    const [note, setNote] = useState("")
    const [touched, setTouched] = useState(false)
    const full = entries.length >= limits.max_entries
    const parsed = parseRule(raw)
    const duplicate = "cidr" in parsed ? entries.findIndex((e) => e.cidr === parsed.cidr) : -1
    const invalid = "reason" in parsed && touched
    const issue = noteIssue(note, limits.max_note_runes)
    return (
        <form
            noValidate
            className="grid items-start gap-3 border-b px-5 py-3 max-md:p-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]"
            onSubmit={(event) => {
                event.preventDefault()
                setTouched(true)
                if (loading || full || duplicate >= 0 || issue || "reason" in parsed) return
                append([{ cidr: parsed.cidr, note: trimSpace(note) }])
                setRaw("")
                setNote("")
                setTouched(false)
                document.getElementById("al-cidr")?.focus()
            }}
        >
            <div className="min-w-0">
                <Label
                    htmlFor="al-cidr"
                    className="mb-2 block text-xs text-muted-foreground md:sr-only"
                >
                    {t("add.cidrLabel")}
                </Label>
                <Input
                    id="al-cidr"
                    disabled={loading || full}
                    value={raw}
                    placeholder={t("add.cidrPlaceholder")}
                    className="font-mono text-[13px]"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="text"
                    aria-describedby="al-cidr-help"
                    aria-invalid={invalid || duplicate >= 0}
                    onChange={(e) => {
                        setRaw(e.target.value)
                        setTouched(false)
                    }}
                    onBlur={() => setTouched(!!raw)}
                    onPaste={(e) => {
                        const text = e.clipboardData.getData("text")
                        const trimmed = trimSpace(text)
                        const tokens = trimmed.split(/\s+/)
                        if (
                            /[\n\r,;]/.test(trimmed) ||
                            tokens.filter((token) => /[.:]/.test(token)).length > 1
                        ) {
                            e.preventDefault()
                            openImport(text)
                        }
                    }}
                />
                <div
                    id="al-cidr-help"
                    role="status"
                    aria-live="polite"
                    className={cn(
                        "mt-1 min-h-4 text-xs wrap-anywhere",
                        invalid || duplicate >= 0 ? "text-danger" : "text-muted-foreground",
                    )}
                >
                    {full ? (
                        t("add.full", { max: limits.max_entries })
                    ) : invalid ? (
                        t("reasons." + parsed.reason)
                    ) : duplicate >= 0 ? (
                        <>
                            {t("add.exists", { first: duplicate + 1 })}
                            <Button
                                type="button"
                                variant="link"
                                className="h-auto px-2 text-xs max-md:min-h-11"
                                onClick={() => locate(entries[duplicate].uid)}
                            >
                                {t("add.locate")}
                            </Button>
                        </>
                    ) : "cidr" in parsed && raw !== parsed.cidr ? (
                        t("add.normalized", { cidr: parsed.cidr })
                    ) : null}
                </div>
            </div>
            <div className="min-w-0">
                <Label
                    htmlFor="al-note"
                    className="mb-2 block text-xs text-muted-foreground md:sr-only"
                >
                    {t("add.noteLabel")}
                </Label>
                <Input
                    id="al-note"
                    disabled={loading || full}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t("add.notePlaceholder")}
                    aria-invalid={!!issue}
                    aria-describedby={issue ? "al-note-help" : undefined}
                />
                {issue && (
                    <div id="al-note-help" className="mt-1 text-xs text-danger">
                        {t("reasons." + issue, { max: limits.max_note_runes })}
                    </div>
                )}
            </div>
            <Button
                type="submit"
                variant="outline"
                disabled={loading || full}
                className={maintenanceButtonClass}
            >
                <Plus />
                {t("add.submit")}
            </Button>
        </form>
    )
}

function AllowlistImportDialog({
    initial,
    entries,
    limits,
    append,
    close,
}: {
    initial: string
    entries: DraftEntry[]
    limits: Limits
    append: (items: Entry[]) => void
    close: () => void
}) {
    const { t: common } = useTranslation()
    const t = useLabels()
    const [text, setText] = useState(initial)
    const [debounced, setDebounced] = useState(initial)
    const [partial, setPartial] = useState(0)
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(text), 150)
        return () => clearTimeout(timer)
    }, [text])
    const {
        entries: valid,
        errors,
        skipped,
    } = useMemo(
        () => parseBulkAllowlistInput(debounced, entries, limits.max_note_runes),
        [debounced, entries, limits.max_note_runes],
    )
    const count = valid.length
    const total = entries.length + count
    const over = total - limits.max_entries
    const disabled = !count || over > 0 || debounced !== text
    function submit() {
        if (disabled) return
        append(valid)
        if (!errors.length) {
            close()
            toast.success(t("import.done", { count }))
            return
        }
        const lines = new Set(errors.map((e) => e.line))
        const remaining = text
            .split(/\r?\n/)
            .filter((_, i) => lines.has(i + 1))
            .join("\n")
        setPartial(count)
        setText(remaining)
        setDebounced(remaining)
    }
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) close()
            }}
        >
            <DialogContent className="pg-al-import max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto wrap-anywhere sm:max-w-[600px]">
                <DialogHeader>
                    <DialogTitle>{t("import.title")}</DialogTitle>
                    <DialogDescription>{t("import.description")}</DialogDescription>
                </DialogHeader>
                {(initial || partial > 0) && (
                    <div role="status" className="text-[13px] text-primary">
                        {partial ? t("import.partial", { count: partial }) : t("add.multiDetected")}
                    </div>
                )}
                <div>
                    <Label htmlFor="al-import">{t("import.label")}</Label>
                    <Textarea
                        id="al-import"
                        className="mt-2 max-h-[40dvh] min-h-[180px] font-mono text-xs"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        placeholder={t("import.placeholder")}
                        spellCheck={false}
                    />
                </div>
                <div role="status" aria-live="polite" className="num flex flex-wrap gap-2">
                    {!text && <span className="sr-only">{t("import.previewEmpty")}</span>}
                    <Badge variant={count ? "success" : "secondary"}>
                        {t("import.countAdd", { count })}
                    </Badge>
                    <Badge variant={skipped.length ? "neutral" : "secondary"}>
                        {t("import.countSkipped", { count: skipped.length })}
                    </Badge>
                    <Badge variant={errors.length ? "destructive" : "secondary"}>
                        {t("import.countInvalid", { count: errors.length })}
                    </Badge>
                </div>
                {errors.length > 0 && (
                    <div className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger">
                        <div className="font-medium">{t("import.invalidTitle")}</div>
                        <ol className="mt-1 grid gap-1">
                            {errors.slice(0, 50).map(({ line, raw, reason }, i) => (
                                <li key={i}>
                                    <span className="num">{t("import.line", { line })}</span>{" "}
                                    <code className="font-mono">{raw}</code>{" "}
                                    {t("reasons." + reason, { max: limits.max_note_runes })}
                                </li>
                            ))}
                        </ol>
                        {errors.length > 50 &&
                            t("import.moreInvalid", { count: errors.length - 50 })}
                    </div>
                )}
                {skipped.length > 0 && (
                    <details className="text-[13px] text-muted-foreground">
                        <summary className="cursor-pointer">
                            {t("import.skippedToggle", { count: skipped.length })}
                        </summary>
                        <ol>
                            {skipped.map(({ line, raw, first }, i) => (
                                <li key={i}>
                                    {t("import.line", { line })}{" "}
                                    <code className="font-mono">{raw}</code>{" "}
                                    {first
                                        ? t("import.skippedRepeat", { first })
                                        : t("import.skippedExisting")}
                                </li>
                            ))}
                        </ol>
                    </details>
                )}
                {over > 0 && (
                    <div role="alert" className="text-[13px] text-danger">
                        {t("import.overLimit", { max: limits.max_entries, total, over })}
                    </div>
                )}
                <DialogFooter className="max-md:flex-col-reverse">
                    <Button variant="outline" className={maintenanceButtonClass} onClick={close}>
                        {common("Cancel")}
                    </Button>
                    <Button className={maintenanceButtonClass} onClick={submit} disabled={disabled}>
                        {t("import.submit", { count })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

type RuleRow = DraftEntry & {
    index: number
    isNew: boolean
    recent: boolean
    matched: boolean
    issue?: string
    max: number
    edit: (note: string) => void
    finishEdit: () => void
    remove: () => void
}
function RuleNote({ entry }: { entry: RuleRow }) {
    const t = useLabels()
    const [focused, setFocused] = useState(false)
    const original = useRef("")
    const { uid, cidr, note, max, edit } = entry
    const issue = noteIssue(note, max)
    const count = [...trimSpace(note)].length
    return (
        <div className="min-w-0">
            <Input
                className="pg-al-note"
                id={"al-note-" + uid}
                value={note}
                aria-label={t("table.noteAria", { cidr })}
                placeholder={t("table.notePlaceholder")}
                aria-invalid={!!issue}
                aria-describedby={issue ? "al-issue-" + uid : undefined}
                onChange={(e) => edit(e.target.value)}
                onFocus={() => {
                    original.current = note
                    setFocused(true)
                }}
                onBlur={() => {
                    setFocused(false)
                    entry.finishEdit()
                }}
                onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if (e.key === "Escape") edit(original.current)
                    if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur()
                }}
            />
            {focused && count > max - 20 && (
                <div
                    className={cn(
                        "num text-right text-[11px]",
                        issue ? "text-danger" : "text-muted-foreground",
                    )}
                >
                    {t("table.noteCounter", { count, max })}
                </div>
            )}
            {issue && (
                <div id={"al-issue-" + uid} className="text-xs whitespace-normal text-danger">
                    {t("reasons." + issue, { max })}
                </div>
            )}
        </div>
    )
}

function AllowlistTable({ rows, empty }: { rows: RuleRow[]; empty: ReactNode }) {
    const t = useLabels()
    const { t: common } = useTranslation()
    // Stable cell component types keep focus/selection intact on every note edit.
    const columns = useMemo(() => {
        const defs: ColumnDef<typeof selectableTableFeatures, RuleRow>[] = [
            {
                id: "index",
                header: t("table.index"),
                meta: { mobile: "hide" },
                cell: ({ row }) => <span className="pg-id num">{row.original.index + 1}</span>,
            },
            {
                id: "cidr",
                header: t("table.rule"),
                cell: ({ row }) => {
                    const { cidr, index, issue, recent, isNew, matched } = row.original
                    return (
                        <div data-row-recent={recent || undefined}>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="pg-id num sm:hidden">
                                    {t("table.index")}
                                    {index + 1}
                                </span>
                                <Address value={cidr} />
                                {matched && <Badge variant="success">{t("table.current")}</Badge>}
                                {isNew && <Badge>{t("table.isNew")}</Badge>}
                            </div>
                            {issue && (
                                <div
                                    data-row-issue
                                    className="mt-1 text-xs whitespace-normal text-danger"
                                >
                                    {issue}
                                </div>
                            )}
                        </div>
                    )
                },
            },
            {
                id: "type",
                header: t("table.type"),
                cell: ({ row }) => {
                    const { cidr } = row.original
                    return (
                        <Badge variant="secondary">
                            {t(
                                cidr.includes("/")
                                    ? "table.typeCidr"
                                    : cidr.includes(":")
                                      ? "table.typeIpv6"
                                      : "table.typeIpv4",
                            )}
                        </Badge>
                    )
                },
            },
            {
                id: "note",
                header: t("table.note"),
                cell: ({ row }) => <RuleNote entry={row.original} />,
            },
            {
                id: "actions",
                header: () => <span className="sr-only">{common("Actions")}</span>,
                cell: ({ row }) => (
                    <Button
                        variant="ghost"
                        size="icon"
                        id={"al-delete-" + row.original.uid}
                        className="hover:bg-danger/10 hover:text-danger max-md:size-11"
                        aria-label={t("table.delete", { cidr: row.original.cidr })}
                        onClick={row.original.remove}
                    >
                        <Trash2 />
                    </Button>
                ),
            },
        ]
        return mobileColumns(defs, "cidr", ["note"])
    }, [t, common])
    const table = useTable({
        features: selectableTableFeatures,
        data: rows,
        columns,
        getRowId: (row) => row.uid,
    })
    return <DataTable className="pg-al-table" columnCount={5} table={table} empty={empty} />
}

function RuleToolbar({
    search = "",
    shown = 0,
    total = 0,
    change,
    open,
}: {
    search?: string
    shown?: number
    total?: number
    change?: (term: string) => void
    open?: () => void
}) {
    const t = useLabels()
    return (
        <Toolbar className="pg-al-toolbar flex-wrap">
            <div className="relative flex w-full items-center md:max-w-[280px]">
                <Search className="absolute left-3 size-4 text-muted-foreground" />
                <Input
                    type="search"
                    disabled={!change}
                    className="h-9 pl-9"
                    aria-label={t("toolbar.search")}
                    placeholder={t("toolbar.searchPlaceholder")}
                    value={search}
                    onChange={(e) => change?.(e.target.value)}
                />
            </div>
            {search && (
                <span className="num text-xs text-muted-foreground">
                    {t("toolbar.shown", { shown, total })}
                </span>
            )}
            <Button
                variant="outline"
                size="sm"
                className="ml-auto max-md:min-h-11"
                disabled={!open}
                onClick={open}
            >
                <Upload />
                {t("toolbar.import")}
            </Button>
        </Toolbar>
    )
}

function AllowlistConfirmDialog({
    kind,
    counts,
    count,
    max,
    ip,
    close,
    confirm,
}: {
    kind: Confirm
    counts: ChangeCount
    count: number
    max: number
    ip: string
    close: () => void
    confirm: () => void
}) {
    const { t: common } = useTranslation()
    const t = useLabels()
    const summary = kind === "enable" || kind === "tighten"
    const prefix = "confirm." + kind + "."
    return (
        <AlertDialog
            open
            onOpenChange={(open) => {
                if (!open) close()
            }}
        >
            <MaintenanceDialogContent>
                <div
                    className={cn(
                        "sh-confirm-icon",
                        summary && "pg-al-positive bg-primary/12 text-primary",
                    )}
                >
                    {summary ? (
                        <ShieldCheck />
                    ) : kind === "disable" ? (
                        <ShieldOff />
                    ) : (
                        <AlertTriangle />
                    )}
                </div>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t(prefix + "title")}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t(prefix + "description", { count, removed: counts.removed })}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {summary && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl border bg-muted/40 p-3 text-[13px]">
                        <dt>{t("confirm.summaryRules")}</dt>
                        <dd className="num font-mono">{t("status.rulesValue", { count, max })}</dd>
                        <dt>{t("confirm.summaryCurrentIp")}</dt>
                        <dd className="flex min-w-0 flex-wrap items-center gap-x-2">
                            <code className="font-mono">{ip}</code>
                            <span className="inline-flex items-center gap-1 text-success">
                                <Check className="size-3.5" />
                                {t("confirm.summaryCurrentIpOk")}
                            </span>
                        </dd>
                        {(counts.added > 0 || counts.removed > 0) && (
                            <>
                                <dt>{t("confirm.summaryChanges")}</dt>
                                <dd className="num">{t("confirm.summaryChangesValue", counts)}</dd>
                            </>
                        )}
                    </dl>
                )}
                <MaintenanceDialogFooter>
                    <AlertDialogCancel className={maintenanceButtonClass}>
                        {kind === "discard" ? t("confirm.discard.keep") : common("Cancel")}
                    </AlertDialogCancel>
                    <Button
                        variant={summary ? "default" : "destructive"}
                        className={maintenanceButtonClass}
                        onClick={() => {
                            close()
                            confirm()
                        }}
                    >
                        {t(prefix + "action")}
                    </Button>
                </MaintenanceDialogFooter>
            </MaintenanceDialogContent>
        </AlertDialog>
    )
}

function AllowlistSaveBar({
    counts,
    saving,
    block,
    save,
    discard,
}: {
    counts: ChangeCount
    saving: boolean
    block?: string
    save: () => void
    discard: () => void
}) {
    const t = useLabels()
    const changes = [
        counts.added && t("save.summaryAdded", { count: counts.added }),
        counts.removed && t("save.summaryRemoved", { count: counts.removed }),
        counts.edited && t("save.summaryEdited", { count: counts.edited }),
    ].filter(Boolean)
    return (
        <div className="pg-settings-save pg-al-save glass" data-block={block}>
            <div className="pg-unsaved num mr-auto">
                <span />
                {block ? (
                    <strong className={block === "al-lock" ? "text-danger" : "text-warning"}>
                        {t(block === "al-lock" ? "save.blocked" : "save.unknownBlocked")}
                    </strong>
                ) : (
                    [t("save.unsaved"), ...changes].join(" · ")
                )}
            </div>
            <Button variant="outline" className="max-md:order-last" onClick={discard}>
                {t("save.discard")}
            </Button>
            <Button
                disabled={saving}
                aria-busy={saving}
                aria-disabled={!!block || saving}
                aria-describedby={block}
                variant={block || saving ? "secondary" : "default"}
                onClick={save}
            >
                {saving ? (
                    <>
                        <LoaderCircle className="pg-saving" />
                        {t("save.saving")}
                    </>
                ) : (
                    t("save.submit")
                )}
            </Button>
        </div>
    )
}

function AllowlistResult({
    result,
    reason,
    reload,
    reloading,
    dismiss,
}: {
    result: Result
    reason: ReactNode
    reload: () => void
    reloading: boolean
    dismiss: () => void
}) {
    const t = useLabels()
    if (result.kind === "rejected")
        return (
            <div id="al-result" role="alert" tabIndex={-1} className={dangerBox}>
                <div className="min-w-0 flex-1">
                    <div className="font-medium">{t("errors.rejectedTitle")}</div>
                    {reason}
                </div>
                <Button
                    variant="ghost"
                    size="icon"
                    className="max-md:size-11"
                    onClick={dismiss}
                    aria-label={t("errors.dismiss")}
                >
                    <X />
                </Button>
            </div>
        )
    if (result.kind === "unknown")
        return (
            <div
                id="al-result"
                role="alert"
                tabIndex={-1}
                className={cn(warningBox, "border-warning/30 bg-warning/10 text-warning")}
            >
                <AlertTriangle className="size-5" />
                <div className="min-w-0 flex-1">
                    <div className="font-medium">{t("errors.unknownTitle")}</div>
                    <p>{t("errors.unknownBody")}</p>
                    <p className="mt-1">
                        <MaintenanceIssueText issue={result.issue} />
                    </p>
                    {["forbidden", "sessionExpired"].includes(result.issue.kind) && (
                        <p>{t("errors.lockedHint")}</p>
                    )}
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={reloading}
                    className={maintenanceButtonClass}
                    onClick={reload}
                >
                    <RotateCw className={reloading ? "pg-saving" : ""} />
                    {t(reloading ? "errors.reloading" : "errors.reload")}
                </Button>
            </div>
        )
    return (
        <div
            id="al-result"
            role="status"
            className={cn(
                warningBox,
                result.kind === "reloadedSame"
                    ? "border-success/30 bg-success/10 text-success"
                    : "bg-muted/40 text-muted-foreground",
            )}
        >
            {t("errors." + result.kind)}
        </div>
    )
}

function validate(entries: DraftEntry[], limits: Limits): AllowlistError | undefined {
    if (entries.length > limits.max_entries) return { kind: "tooMany" }
    const seen = new Map<string, number>()
    for (const [index, entry] of entries.entries()) {
        const rule = parseRule(entry.cidr)
        if ("reason" in rule) return { kind: "invalidEntry", index, reason: rule.reason }
        const reason = noteIssue(entry.note, limits.max_note_runes)
        if (reason) return { kind: "invalidEntry", index, reason }
        const first = seen.get(rule.cidr)
        if (first !== undefined) return { kind: "duplicateEntry", index, first }
        seen.set(rule.cidr, index)
    }
}

function AllowlistEditor({
    saved,
    replace,
    readError,
    retry,
}: {
    saved: WebAllowlistState
    replace: (data: WebAllowlistState) => Promise<unknown>
    readError?: unknown
    retry: () => void
}) {
    const t = useLabels()
    const { start } = useMaintenanceRequest()
    const [draft, setDraft] = useState<Draft>(() => ({
        enabled: saved.enabled,
        entries: saved.entries.map(newEntry),
    }))
    const [search, setSearch] = useState("")
    const [editing, setEditing] = useState<string>()
    const [recent, setRecent] = useState<string[]>([])
    const [bulk, setBulk] = useState<string>()
    const [confirmation, setConfirmation] = useState<Confirm>()
    const [saving, setSaving] = useState(false)
    const [reloading, setReloading] = useState(false)
    const [reloadError, setReloadError] = useState<MaintenanceIssue>()
    const [result, setResult] = useState<Result>()
    const { entries, enabled } = draft
    const count = entries.length
    const max = saved.max_entries
    const dirty = !sameConfig(saved, draft)
    const full = count >= max
    const addr = parseRule(saved.current_ip)
    const ip = "cidr" in addr && !saved.current_ip.includes("/") ? addr.cidr : ""
    const covered = !!ip && entriesCoverIP(entries, ip)
    const lock: Lock | undefined = !enabled
        ? undefined
        : !ip
          ? "unavailable"
          : !count
            ? "empty"
            : !covered
              ? "notIncluded"
              : undefined
    const block = result?.kind === "unknown" ? "al-result" : lock ? "al-lock" : undefined
    const savedNotes = new Map(saved.entries.map((e) => [e.cidr, e.note ?? ""]))
    const added = entries.filter((e) => !savedNotes.has(e.cidr)).length
    const counts = {
        added,
        removed: savedNotes.size - count + added,
        edited: entries.filter(
            (e) => savedNotes.has(e.cidr) && savedNotes.get(e.cidr) !== trimSpace(e.note),
        ).length,
    }
    useEffect(() => {
        if (!recent.length) return
        const timer = setTimeout(() => setRecent([]), 1500)
        return () => clearTimeout(timer)
    }, [recent])
    useEffect(() => {
        if (result?.kind !== "reloadedSame") return
        const timer = setTimeout(() => setResult(undefined), 3000)
        return () => clearTimeout(timer)
    }, [result])
    useEffect(() => {
        if (!dirty) return
        function warn(e: BeforeUnloadEvent) {
            e.preventDefault()
            e.returnValue = true
        }
        window.addEventListener("beforeunload", warn)
        return () => window.removeEventListener("beforeunload", warn)
    }, [dirty])

    function change(next: Draft) {
        setDraft(next)
        if (result?.kind !== "unknown") setResult(undefined)
    }
    function reset(data: WebAllowlistState) {
        change({ enabled: data.enabled, entries: data.entries.map(newEntry) })
        setSearch("")
        setEditing(undefined)
        setRecent([])
    }
    function append(items: Entry[], focusNote = false) {
        if (count + items.length > max || !items.length) return
        const rows = items.map(newEntry)
        change({ enabled, entries: [...entries, ...rows] })
        setSearch("")
        setRecent(rows.map((row) => row.uid))
        focusTarget("al-note-" + rows[0].uid, focusNote, "nearest")
    }
    function addCurrent(inLockAlert = false) {
        if (!ip || covered) return null
        return (
            <Button
                size="sm"
                variant={inLockAlert ? "default" : "outline"}
                disabled={full}
                className={cn(
                    maintenanceButtonClass,
                    "h-auto min-h-8 py-1 whitespace-normal wrap-anywhere",
                )}
                title={full ? t("connection.limitReached", { max }) : undefined}
                onClick={() => append([{ cidr: ip, note: t("connection.defaultNote") }], true)}
            >
                <Plus />
                {t(inLockAlert ? "connection.addCurrentWithIp" : "connection.addCurrent", { ip })}
            </Button>
        )
    }
    function reject(error: AllowlistError, uids: string[]) {
        setResult({ kind: "rejected", error, uids })
        if ("index" in error && uids[error.index]) {
            setSearch("")
            focusTarget(
                "al-note-" + uids[error.index],
                error.kind === "invalidEntry" && error.reason.startsWith("note_"),
            )
        } else focusTarget("al-result")
    }
    async function reload() {
        if (reloading) return
        setReloading(true)
        setReloadError(undefined)
        const signal = start()
        try {
            const latest = await getWebAllowlist(signal)
            if (result?.kind === "unknown") {
                await replace(latest)
                const same = sameConfig(draft, latest) && sameConfig(result.submitted, latest)
                setResult({ kind: same ? "reloadedSame" : "reloadedDiff" })
            } else {
                // An IP drift rejection must not silently replace the user's baseline or draft.
                const { current_ip, current_ip_allowed, current_ip_matched, via_trusted_proxy } =
                    latest
                await replace({
                    ...saved,
                    current_ip,
                    current_ip_allowed,
                    current_ip_matched,
                    via_trusted_proxy,
                })
            }
        } catch (error) {
            if (signal.aborted) return
            const issue = maintenanceIssue(error)
            if (result?.kind === "unknown") setResult({ ...result, issue })
            else setReloadError(issue)
        } finally {
            setReloading(false)
        }
    }
    async function save(confirmed = false) {
        if (saving || reloading || !dirty) return
        // An edit with a local error must not replace the unresolved PUT receipt.
        if (result?.kind === "unknown") return focusTarget("al-result")
        const uids = entries.map((e) => e.uid)
        const local = validate(entries, saved)
        if (local) return reject(local, uids)
        if (block) return focusTarget(block)
        if (!confirmed) {
            if (enabled && !saved.enabled) return setConfirmation("enable")
            if (!enabled && saved.enabled) return setConfirmation("disable")
            if (enabled && counts.removed) return setConfirmation("tighten")
        }
        const submitted = normalized(draft)
        const signal = start()
        setSaving(true)
        setResult(undefined)
        try {
            const updated = await updateWebAllowlist(submitted, signal)
            await replace(updated)
            reset(updated)
            setReloadError(undefined)
            toast.success(t(updated.enabled ? "save.successEnabled" : "save.successDisabled"))
        } catch (error) {
            if (signal.aborted) return
            const parsed = parseWebAllowlistError(error)
            if (parsed.kind === "unknown") {
                setResult({ kind: "unknown", issue: parsed.issue, submitted })
                focusTarget("al-result")
            } else {
                reject(parsed, uids)
                if (
                    parsed.kind === "currentIpNotIncluded" ||
                    parsed.kind === "currentIpUnavailable"
                )
                    await reload()
            }
        } finally {
            setSaving(false)
        }
    }

    let reason: ReactNode
    const highlights = new Map<string, string>()
    if (result?.kind === "rejected") {
        const { error, uids } = result
        if ("issue" in error) reason = <MaintenanceIssueText issue={error.issue} />
        else if (error.kind === "invalidEntry") {
            const issue = t("reasons." + error.reason, { max: saved.max_note_runes })
            reason = t("errors.invalidEntry", { row: error.index + 1, reason: issue })
            highlights.set(uids[error.index], issue)
        } else if (error.kind === "duplicateEntry") {
            const label = t("errors.duplicateEntry", {
                row: error.index + 1,
                first: error.first + 1,
            })
            reason = label
            highlights.set(uids[error.index], label)
            highlights.set(uids[error.first], label)
        } else reason = t("errors." + error.kind, { max, ip: ip || "—" })
    }
    const term = search.trim().toLowerCase()
    const visible = entries
        .map((entry, index) => ({ ...entry, index }))
        .filter(
            (entry) =>
                !term ||
                entry.uid === editing ||
                entry.cidr.toLowerCase().includes(term) ||
                entry.note.toLowerCase().includes(term) ||
                entriesCoverIP([entry], term),
        )
    const rows = visible.map((entry, i) => ({
        ...entry,
        isNew: !savedNotes.has(entry.cidr),
        recent: recent.includes(entry.uid),
        matched: !!ip && entriesCoverIP([entry], ip),
        max: saved.max_note_runes,
        issue: highlights.get(entry.uid),
        edit: (note: string) => {
            // Do not unmount a focused note as soon as it stops matching the search.
            if (term) setEditing(entry.uid)
            change({
                enabled,
                entries: entries.map((e) => (e.uid === entry.uid ? { ...e, note } : e)),
            })
        },
        finishEdit: () => setEditing(undefined),
        remove: () => {
            const next = visible[i + 1] ?? visible[i - 1]
            change({ enabled, entries: entries.filter((e) => e.uid !== entry.uid) })
            focusTarget(next ? "al-delete-" + next.uid : "al-cidr")
        },
    }))
    const retryButton = (
        <Button size="sm" variant="outline" className={maintenanceButtonClass} onClick={reload}>
            <RotateCw />
            {t("lock.reload")}
        </Button>
    )
    return (
        <fieldset
            disabled={saving || reloading}
            className="flex min-w-0 flex-col gap-4 max-md:gap-3"
        >
            <AllowlistStatus
                {...{ saved, draft, dirty, ip, covered }}
                toggle={(value) => change({ enabled: value, entries })}
                addCurrent={addCurrent()}
            />
            {lock && (
                <AllowlistLockAlert
                    lock={lock}
                    ip={ip}
                    action={ip ? addCurrent(true) : retryButton}
                />
            )}
            {result && (
                <AllowlistResult
                    {...{ result, reason, reload, reloading }}
                    dismiss={() => setResult(undefined)}
                />
            )}
            {readError || reloadError ? (
                <div>
                    <PageErrorNotice retry={reloadError ? reload : retry} />
                    <div className="mt-1 text-xs text-muted-foreground">
                        <MaintenanceIssueText issue={reloadError ?? maintenanceIssue(readError)} />
                    </div>
                </div>
            ) : null}
            <AllowlistScope />
            <Panel>
                <RuleToolbar
                    search={search}
                    change={setSearch}
                    shown={rows.length}
                    total={count}
                    open={() => setBulk("")}
                />
                <AllowlistAddRow
                    entries={entries}
                    limits={saved}
                    append={append}
                    openImport={setBulk}
                    locate={(uid) => {
                        setSearch("")
                        setRecent([uid])
                        focusTarget("al-note-" + uid)
                    }}
                />
                <AllowlistTable
                    rows={rows}
                    empty={
                        term ? (
                            <EmptyState
                                icon={Search}
                                title={t("empty.searchTitle")}
                                description={t("empty.searchDescription")}
                                action={
                                    <Button
                                        variant="ghost"
                                        className="max-md:min-h-11"
                                        onClick={() => setSearch("")}
                                    >
                                        {t("empty.clearSearch")}
                                    </Button>
                                }
                            />
                        ) : (
                            <EmptyState
                                icon={ShieldCheck}
                                title={t("empty.title")}
                                description={saved.enabled ? undefined : t("empty.description")}
                                action={addCurrent()}
                            />
                        )
                    }
                />
            </Panel>
            {(dirty || saving) && (
                <AllowlistSaveBar
                    {...{ counts, saving, block }}
                    save={() => save()}
                    discard={() => setConfirmation("discard")}
                />
            )}
            {bulk !== undefined && (
                <AllowlistImportDialog
                    initial={bulk}
                    entries={entries}
                    limits={saved}
                    append={append}
                    close={() => setBulk(undefined)}
                />
            )}
            {confirmation && (
                <AllowlistConfirmDialog
                    kind={confirmation}
                    {...{ counts, count, max, ip }}
                    close={() => setConfirmation(undefined)}
                    confirm={() => (confirmation === "discard" ? reset(saved) : save(true))}
                />
            )}
        </fieldset>
    )
}

function AllowlistResource({ active }: { active: boolean }) {
    const { start } = useMaintenanceRequest()
    const [activatedOnce, setActivatedOnce] = useState(active)
    useEffect(() => {
        if (active) setActivatedOnce(true)
    }, [active])
    const { data, error, mutate } = useSWR(
        active || activatedOnce ? webAllowlistPath : null,
        () => getWebAllowlist(start()),
        { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
    )
    if (!active && !activatedOnce) return null
    if (data)
        return (
            <AllowlistEditor
                saved={data}
                replace={(value) => mutate(value, { revalidate: false })}
                readError={error}
                retry={() => mutate()}
            />
        )
    return (
        <div className="flex min-w-0 flex-col gap-4 max-md:gap-3">
            {error ? (
                <>
                    <PageErrorNotice retry={() => mutate()} />
                    <div className="text-xs text-muted-foreground">
                        <MaintenanceIssueText issue={maintenanceIssue(error)} />
                    </div>
                </>
            ) : (
                <Panel className="grid lg:grid-cols-2" aria-busy>
                    {[0, 1].map((i) => (
                        <div key={i} className="space-y-3 p-5">
                            <Skeleton className="h-4 w-2/5" />
                            <Skeleton className="h-5 w-3/5" />
                            <Skeleton className="h-4 w-[30%]" />
                        </div>
                    ))}
                </Panel>
            )}
            <AllowlistScope />
            {!error && (
                <Panel aria-busy>
                    <RuleToolbar />
                    <AllowlistAddRow
                        loading
                        entries={[]}
                        limits={{ max_entries: 500, max_note_runes: 120 }}
                        append={() => {}}
                        locate={() => {}}
                        openImport={() => {}}
                    />
                    <div className="space-y-6 p-5">
                        {[60, 45, 55, 35].map((w) => (
                            <Skeleton key={w} className="h-4" style={{ width: w + "%" }} />
                        ))}
                    </div>
                </Panel>
            )}
        </div>
    )
}

export function WebAllowlistPanel({ active }: { active: boolean }) {
    // Isolate admin-only data across logout, role changes and fresh visits.
    return (
        <SWRConfig value={{ provider: () => new Map() }}>
            <AllowlistResource active={active} />
        </SWRConfig>
    )
}
