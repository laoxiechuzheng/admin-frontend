import { swrFetcher } from "@/api/api"
import { deleteWAF } from "@/api/waf"
import { ActionButtonGroup } from "@/components/action-button-group"
import { DataTable } from "@/components/data-table"
import { HeaderButtonGroup } from "@/components/header-button-group"
import { EmptyState, Page, PageHeader, Panel, Toolbar } from "@/components/page"
import { Checkbox } from "@/components/ui/checkbox"
import {
    Pagination,
    PaginationContent,
    PaginationEllipsis,
    PaginationItem,
    PaginationLink,
    PaginationNext,
    PaginationPrevious,
} from "@/components/ui/pagination"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { WebAllowlistPanel } from "@/components/web-allowlist-panel"
import { useAuth } from "@/hooks/useAuth"
import { selectableTableFeatures } from "@/lib/table"
import {
    GithubComNezhahqNezhaModelValueArrayModelWAFApiMock,
    ModelWAFApiMock,
    wafBlockIdentifiers,
    wafBlockReasons,
} from "@/types"
import { ColumnDef, useTable } from "@tanstack/react-table"
import { ShieldAlert } from "lucide-react"
import { useEffect, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import useSWR from "swr"

import { CopyValue, PageErrorNotice, mobileColumns } from "./lumen-page-parts"

export default function WAFPage() {
    const { t } = useTranslation()
    const { profile, loading: authLoading } = useAuth()
    const [searchParams, setSearchParams] = useSearchParams()
    const page = Number(searchParams.get("page")) || 1
    const pageSize = Number(searchParams.get("pageSize")) || 10

    // 计算 offset
    const offset = (page - 1) * pageSize

    const { data, mutate, error, isLoading } =
        useSWR<GithubComNezhahqNezhaModelValueArrayModelWAFApiMock>(
            `/api/v1/waf?offset=${offset}&limit=${pageSize}`,
            swrFetcher,
        )

    const isAdmin = profile?.role === 0
    const canManage = !authLoading && isAdmin
    const tab = searchParams.get("tab") === "allowlist" ? "allowlist" : "blocks"
    function setTab(value: string) {
        const next = new URLSearchParams(searchParams)
        if (value === "allowlist") next.set("tab", value)
        else next.delete("tab")
        setSearchParams(next, { replace: true })
    }

    useEffect(() => {
        if (error)
            toast(t("Error"), {
                description: t(`Error fetching resource: ${error.message}.`),
            })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [error])

    let columns: ColumnDef<typeof selectableTableFeatures, ModelWAFApiMock>[] = [
        {
            id: "select",
            header: ({ table }) => (
                <Checkbox
                    checked={
                        table.getIsAllPageRowsSelected() ||
                        (table.getIsSomePageRowsSelected() && "indeterminate")
                    }
                    onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
                    aria-label="Select all"
                />
            ),
            cell: ({ row }) => (
                <Checkbox
                    checked={row.getIsSelected()}
                    onCheckedChange={(value) => row.toggleSelected(!!value)}
                    aria-label="Select row"
                />
            ),
            enableHiding: false,
        },
        {
            header: "IP",
            accessorKey: "ip",
            accessorFn: (row) => row.ip,
            cell: ({ row }) => <CopyValue value={row.original.ip} />,
        },
        {
            header: t("Count"),
            accessorKey: "count",
            accessorFn: (row) => row.count,
        },
        {
            header: t("LastBlockReason"),
            accessorKey: "lastBlockReason",
            accessorFn: (row) => row.block_reason,
            cell: ({ row }) => <span>{wafBlockReasons[row.original.block_reason] || ""}</span>,
        },
        {
            header: t("BlockIdentifier"),
            accessorKey: "BlockIdentifier",
            accessorFn: (row) => {
                return wafBlockIdentifiers[row.block_identifier] || row.block_identifier
            },
        },
        {
            header: t("LastBlockTime"),
            accessorKey: "lastBlockTime",
            accessorFn: (row) => row.block_timestamp,
            cell: ({ row }) => {
                const s = row.original
                const date = new Date((s.block_timestamp || 0) * 1000)
                return <span>{date.toISOString()}</span>
            },
        },
        {
            id: "actions",
            header: t("Actions"),
            cell: ({ row }) => {
                const s = row.original
                return (
                    <ActionButtonGroup
                        className="flex gap-2"
                        delete={{
                            fn: deleteWAF,
                            id: s.ip || "",
                            mutate: mutate,
                        }}
                    >
                        <></>
                    </ActionButtonGroup>
                )
            },
        },
    ]

    if (!canManage) {
        columns = columns.filter((c) => c.id !== "actions" && c.id !== "select")
    }

    const dataCache = useMemo(() => {
        return data?.value ?? []
    }, [data])

    const table = useTable({
        features: selectableTableFeatures,
        data: dataCache,
        columns: mobileColumns(columns, "ip", ["lastBlockTime"]),
    })

    const selectedRows = table.getSelectedRowModel().rows

    const renderPagination = () => {
        if (!data?.pagination) return null

        const { total } = data.pagination
        const totalPages = Math.ceil(total / pageSize)

        const handlePageChange = (newPage: number) => {
            if (newPage < 1 || newPage > totalPages) return
            setSearchParams({ page: newPage.toString(), pageSize: pageSize.toString() })
        }

        // 计算要显示的页码范围
        const getPageNumbers = () => {
            const pages: number[] = []
            const maxVisiblePages = 5

            if (totalPages <= maxVisiblePages) {
                return Array.from({ length: totalPages }, (_, i) => i + 1)
            }

            // 始终显示第一页
            pages.push(1)

            let startPage = Math.max(2, page - 1)
            let endPage = Math.min(totalPages - 1, page + 1)

            if (page <= 3) {
                endPage = Math.min(maxVisiblePages - 1, totalPages - 1)
            } else if (page >= totalPages - 2) {
                startPage = Math.max(2, totalPages - (maxVisiblePages - 2))
            }

            if (startPage > 2) {
                pages.push(-1) // 表示省略号
            }

            for (let i = startPage; i <= endPage; i++) {
                pages.push(i)
            }

            if (endPage < totalPages - 1) {
                pages.push(-1) // 表示省略号
            }

            // 始终显示最后一页
            if (totalPages > 1) {
                pages.push(totalPages)
            }

            return pages
        }

        return (
            <div className="pg-pagination">
                <div className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {t("Total")}: {total}
                </div>
                <Pagination className="mx-0 w-auto justify-end">
                    <PaginationContent>
                        <PaginationItem>
                            <PaginationPrevious
                                onClick={() => handlePageChange(page - 1)}
                                className={
                                    page <= 1 ? "pointer-events-none opacity-50" : "cursor-pointer"
                                }
                            />
                        </PaginationItem>

                        {getPageNumbers().map((pageNum, idx) =>
                            pageNum === -1 ? (
                                <PaginationItem key={`ellipsis-${idx}`}>
                                    <PaginationEllipsis />
                                </PaginationItem>
                            ) : (
                                <PaginationItem key={pageNum}>
                                    <PaginationLink
                                        onClick={() => handlePageChange(pageNum)}
                                        isActive={pageNum === page}
                                    >
                                        {pageNum}
                                    </PaginationLink>
                                </PaginationItem>
                            ),
                        )}

                        <PaginationItem>
                            <PaginationNext
                                onClick={() => handlePageChange(page + 1)}
                                className={
                                    page >= totalPages
                                        ? "pointer-events-none opacity-50"
                                        : "cursor-pointer"
                                }
                            />
                        </PaginationItem>
                    </PaginationContent>
                </Pagination>
            </div>
        )
    }

    const blocks = (
        <>
            {error && <PageErrorNotice retry={() => mutate()} />}
            <Panel>
                {canManage && (
                    <Toolbar selected={selectedRows.length}>
                        <HeaderButtonGroup
                            className="flex flex-wrap items-center gap-2"
                            delete={{
                                fn: deleteWAF,
                                id: selectedRows.map((r) => r.original.ip || ""),
                                mutate: mutate,
                            }}
                        />
                    </Toolbar>
                )}
                <DataTable
                    table={table}
                    columnCount={columns.length}
                    isLoading={isLoading}
                    empty={<EmptyState icon={ShieldAlert} />}
                />
                {renderPagination()}
            </Panel>
        </>
    )

    return (
        <Page className="pg-workspace">
            <PageHeader title={t("WAF")} description={t("Shell.Desc.WAF")} />
            {canManage ? (
                <Tabs value={tab} onValueChange={setTab}>
                    <TabsList
                        className="max-sm:w-full"
                        aria-label={t("v2Pages.allowlist.tabs.label")}
                    >
                        <TabsTrigger className="max-sm:flex-1" value="blocks">
                            {t("v2Pages.allowlist.tabs.blocks")}
                        </TabsTrigger>
                        <TabsTrigger className="max-sm:flex-1" value="allowlist">
                            {t("v2Pages.allowlist.tabs.allowlist")}
                        </TabsTrigger>
                    </TabsList>
                    <TabsContent value="blocks" className="mt-4">
                        {blocks}
                    </TabsContent>
                    <TabsContent
                        value="allowlist"
                        forceMount
                        className="mt-4 data-[state=inactive]:hidden"
                    >
                        <WebAllowlistPanel active={tab === "allowlist"} key={profile?.id} />
                    </TabsContent>
                </Tabs>
            ) : (
                blocks
            )}
        </Page>
    )
}
