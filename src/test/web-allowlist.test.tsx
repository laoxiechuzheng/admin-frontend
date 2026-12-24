import { ApiResponseError } from "@/api/api"
import {
    WebAllowlistState,
    getWebAllowlist,
    parseWebAllowlistError,
    updateWebAllowlist,
    webAllowlistPath,
} from "@/api/web-allowlist"
import i18n from "@/lib/i18n"
import WAFPage from "@/routes/waf"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const auth = vi.hoisted(() => ({ profile: { role: 0, id: 7 }, loading: false }))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }))
const ip = "203.0.113.7"
const base: WebAllowlistState = {
    enabled: true,
    entries: [{ cidr: ip, note: "home" }, { cidr: "10.0.0.0/24" }],
    current_ip: ip,
    current_ip_matched: true,
    current_ip_allowed: true,
    via_trusted_proxy: true,
    max_entries: 500,
    max_note_runes: 120,
}
const ok = (data: unknown) => Response.json({ success: true, data })
const refused = (code: string) => Response.json({ error: "ApiErrorWebAllowlist" + code })
const fetchMock = vi.fn<typeof fetch>()
const calls = (method = "GET") =>
    fetchMock.mock.calls.filter(
        ([path, init]) => path === webAllowlistPath && init?.method === method,
    )
let read: () => Response | Promise<Response>
let put: () => Response | Promise<Response>
beforeEach(async () => {
    await i18n.changeLanguage("en-US")
    auth.profile.role = 0
    auth.loading = false
    read = () => ok(base)
    put = () => ok(base)
    fetchMock.mockReset().mockImplementation(async (path, init) => {
        if (path === webAllowlistPath) return init?.method === "PUT" ? put() : read()
        if (String(path).startsWith("/api/v1/waf?"))
            return ok({
                value: [{ ip: "192.0.2.1", count: 4, block_timestamp: 10 }],
                pagination: { total: 30 },
            })
        if (path === "/api/v1/refresh-token") return ok(null)
        throw Error("Unexpected URL " + path)
    })
    vi.stubGlobal("fetch", fetchMock)
    document.cookie = "nz-csrf=fixture; Path=/"
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    document.cookie = "nz-csrf=; Max-Age=0; Path=/"
})
function Location() {
    return <output data-testid="url">{useLocation().search}</output>
}
function mount(url = "?tab=allowlist") {
    return render(
        <MemoryRouter initialEntries={["/dashboard/settings/waf" + url]}>
            <SWRConfig value={{ provider: () => new Map() }}>
                <WAFPage />
                <Location />
            </SWRConfig>
        </MemoryRouter>,
    )
}
async function open(overrides: Partial<WebAllowlistState> = {}) {
    read = () => ok({ ...base, ...overrides })
    mount()
    return screen.findByRole("switch")
}
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const change = (element: HTMLElement, value: string) =>
    fireEvent.change(element, { target: { value } })
const note = () => screen.getByLabelText("Note for " + ip) as HTMLInputElement
const save = () => click("Save and apply")
const dialog = () => within(screen.getByRole("alertdialog"))
const tab = (name: string) =>
    fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0, ctrlKey: false })

test.each([
    [0, true],
    [1, false],
    [1, true],
])("S0 role %s loading %s never mounts tabs or requests allowlist", async (role, loading) => {
    auth.profile.role = role
    auth.loading = loading
    mount()
    await screen.findByText("192.0.2.1")
    expect(screen.queryByRole("tablist")).toBeNull()
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(calls()).toHaveLength(0)
})
test("blocks pagination and URL parameters survive tab changes and the inactive draft stays mounted", async () => {
    mount("?page=2&pageSize=10&filter=x")
    await screen.findByText("192.0.2.1")
    expect(screen.getAllByRole("checkbox")).toHaveLength(2)
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/v1/waf?offset=10&limit=10")).toBe(
        true,
    )
    expect(calls()).toHaveLength(0)
    tab("IP allowlist")
    await screen.findByRole("switch")
    expect(screen.getByTestId("url").textContent).toBe("?page=2&pageSize=10&filter=x&tab=allowlist")
    change(note(), "draft")
    tab("Blocked IPs")
    expect(screen.getByTestId("url").textContent).toBe("?page=2&pageSize=10&filter=x")
    tab("IP allowlist")
    expect(note().value).toBe("draft")
    expect(calls()).toHaveLength(1)
})
test("a pending initial GET survives a tab switch and aborts on unmount", () => {
    read = () => new Promise(() => {})
    const page = mount()
    const signal = calls()[0][1]!.signal!
    tab("Blocked IPs")
    expect(signal.aborted).toBe(false)
    page.unmount()
    expect(signal.aborted).toBe(true)
})
test("S1–S2 renders disabled skeleton controls, keeps scope after invalid GET and retries", async () => {
    let resolve!: (r: Response) => void
    read = () =>
        new Promise((done) => {
            resolve = done
        })
    mount()
    expect(screen.queryByRole("switch")).toBeNull()
    expect(button("Add").disabled).toBe(true)
    resolve(ok({ ...base, entries: null }))
    await screen.findByRole("alert")
    expect(screen.getByText("Web access only — Agents are not affected")).toBeTruthy()
    read = () => ok(base)
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button"))
    await screen.findByRole("switch")
})
test("S3/S6/S7 blocks empty enabled draft, adds current IP, confirms enable and supports discard", async () => {
    const toggle = await open({ enabled: false, entries: [], current_ip_matched: false })
    expect(screen.getByText("No allowlist rules yet")).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.getByRole("alert").textContent).toContain("at least one rule")
    for (const action of screen.getAllByRole("button", { name: "Add my IP" })) {
        expect(action.getAttribute("data-variant")).toBe("outline")
    }
    expect(button("Add my IP (" + ip + ")").getAttribute("data-variant")).toBe("default")
    save()
    await waitFor(() => expect(document.activeElement?.id).toBe("al-lock"))
    expect(calls("PUT")).toHaveLength(0)
    click("Add my IP (" + ip + ")")
    await waitFor(() => expect(document.activeElement).toBe(note()))
    expect(note().value).toBe("My IP (added in one click)")
    save()
    expect(dialog().getByText("Turn on the web allowlist?")).toBeTruthy()
    expect(dialog().getByText("1 added · 0 removed")).toBeTruthy()
    expect(document.activeElement).toBe(dialog().getByRole("button", { name: "Cancel" }))
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }))
    click("Discard changes")
    fireEvent.click(dialog().getByRole("button", { name: "Discard changes" }))
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    expect(screen.queryByRole("button", { name: "Save and apply" })).toBeNull()
    expect(calls("PUT")).toHaveLength(0)
})
test("S4/S8: normalize, submit the form, block duplicates, filter by subnet, clear and locate", async () => {
    await open({ enabled: false })
    const input = screen.getByLabelText("IP / CIDR")
    change(input, "10.5.1.23/16")
    expect(screen.getByText("Will be saved as 10.5.0.0/16")).toBeTruthy()
    fireEvent.submit(input.closest("form")!)
    expect(document.activeElement).toBe(input)
    const search = screen.getByRole("searchbox")
    change(search, "10.5.2.5")
    expect(screen.getByText("Showing 1 of 3")).toBeTruthy()
    change(search, "nothing")
    click("Clear search")
    change(input, "10.5.8.9/16")
    expect(screen.getByText("Already listed (rule 3)")).toBeTruthy()
    click("Show")
    await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByLabelText("Note for 10.5.0.0/16")),
    )
    change(input, "1.2.3.4:80")
    fireEvent.blur(input)
    expect(input.getAttribute("aria-invalid")).toBe("true")
})
test("S5/S7 deleting the current rule blocks save until covered again", async () => {
    await open()
    click("Remove " + ip)
    expect(screen.getByRole("alert").textContent).toContain("not covered")
    expect(button("Save and apply").getAttribute("aria-disabled")).toBe("true")
    save()
    expect(calls("PUT")).toHaveLength(0)
    click("Add my IP")
    expect(screen.queryByRole("alert")).toBeNull()
})
test("S15 invalid current IP, reload failure with prior data and successful IP-only retry", async () => {
    const toggle = await open({ enabled: false, current_ip: "::" })
    fireEvent.click(toggle)
    expect(screen.getByRole("alert").textContent).toContain("could not be confirmed")
    save()
    expect(calls("PUT")).toHaveLength(0)
    read = () => new Response(null, { status: 502 })
    click("Reload")
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2))
    expect(note().value).toBe("home")
    read = () => ok({ ...base, entries: [] })
    click("Reload")
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    expect(note().value).toBe("home")
})
test.each(["192.0.2.1\n", "  192.0.2.1\r\n", "\n2001:db8::1/128\n\t"])(
    "single address with surrounding whitespace uses native paste: %j",
    async (text) => {
        await open()
        const accepted = fireEvent.paste(screen.getByLabelText("IP / CIDR"), {
            clipboardData: { getData: () => text },
        })
        expect(accepted).toBe(true)
        expect(screen.queryByRole("dialog")).toBeNull()
    },
)
test.each(["\n", ",", ";", " "])(
    "internal separator %j opens bulk import with an immediate preview",
    async (separator) => {
        await open()
        const text = " 192.0.2.1" + separator + "2001:db8::1\n"
        expect(
            fireEvent.paste(screen.getByLabelText("IP / CIDR"), {
                clipboardData: { getData: () => text },
            }),
        ).toBe(false)
        expect(screen.getByText("To add: 2")).toBeTruthy()
        expect(button("Import (2)").disabled).toBe(false)
    },
)
test("bulk paste, preview canonical duplicates, keep original erroneous lines, fix and import", async () => {
    await open()
    fireEvent.paste(screen.getByLabelText("IP / CIDR"), {
        clipboardData: {
            getData: () => "192.0.2.1 192.0.2.2 # office\n10.0.0.10/24\n  invalid # keep this",
        },
    })
    const modal = within(screen.getByRole("dialog"))
    expect(await modal.findByText("To add: 2")).toBeTruthy()
    expect(modal.getByText("Duplicates skipped: 1")).toBeTruthy()
    expect(modal.getByText("Line 3")).toBeTruthy()
    fireEvent.click(modal.getByRole("button", { name: "Import (2)" }))
    const area = modal.getByRole("textbox") as HTMLTextAreaElement
    expect(area.value).toBe("  invalid # keep this")
    change(area, "192.0.2.3 # fixed")
    fireEvent.click(await modal.findByRole("button", { name: "Import (1)" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getAllByDisplayValue("office")).toHaveLength(2)
    expect(screen.getByDisplayValue("fixed")).toBeTruthy()
    expect(calls("PUT")).toHaveLength(0)
})
test("S14 disables additions at the server limit and reports import overflow", async () => {
    await open({ max_entries: 2 })
    expect(button("Add").disabled).toBe(true)
    click("Bulk import")
    change(within(screen.getByRole("dialog")).getByRole("textbox"), "192.0.2.8")
    expect((await screen.findByRole("alert")).textContent).toContain("exceed the 2-rule limit")
    expect(button("Import (1)").disabled).toBe(true)
})

test.each(["enable", "tighten", "disable"])(
    "S9 %s confirmation, S10 in-flight guard and S11 normalized receipt",
    async (kind) => {
        const toggle = await open({ enabled: kind !== "enable" })
        if (kind === "tighten") click("Remove 10.0.0.0/24")
        else fireEvent.click(toggle)
        let resolve!: (r: Response) => void
        put = () =>
            new Promise((done) => {
                resolve = done
            })
        save()
        const modal = dialog()
        const label =
            kind === "enable"
                ? "Turn on and save"
                : kind === "disable"
                  ? "Turn off allowlist"
                  : "Save and apply"
        expect(modal.getByText(kind === "disable" ? /8008/ : /403/)).toBeTruthy()
        if (kind === "enable") expect(modal.queryByText("Changes")).toBeNull()
        if (kind === "tighten") expect(modal.getByText("0 added · 1 removed")).toBeTruthy()
        expect(calls("PUT")).toHaveLength(0)
        fireEvent.click(modal.getByRole("button", { name: label }))
        expect(screen.queryByRole("alertdialog")).toBeNull()
        expect(button("Saving…").disabled).toBe(true)
        expect(toggle.closest("fieldset")?.disabled).toBe(true)
        const init = calls("PUT")[0][1]!
        expect(init).toMatchObject({
            cache: "no-store",
            redirect: "error",
            headers: { "X-CSRF-Token": "fixture" },
        })
        expect(JSON.parse(String(init.body))).toEqual({
            enabled: kind !== "disable",
            entries:
                kind === "tighten"
                    ? [base.entries[0]]
                    : [base.entries[0], { cidr: "10.0.0.0/24", note: "" }],
        })
        resolve(
            ok({ ...base, enabled: kind !== "disable", entries: [{ cidr: ip, note: "accepted" }] }),
        )
        await screen.findByDisplayValue("accepted")
        expect(screen.queryByRole("button", { name: "Save and apply" })).toBeNull()
        expect(calls()).toHaveLength(1)
    },
)
test("filtered note stays editable until blur even when its text stops matching", async () => {
    await open()
    change(screen.getByRole("searchbox"), "home")
    const input = note()
    fireEvent.focus(input)
    change(input, "m")
    expect(note()).toBe(input)
    change(input, "mobile")
    fireEvent.blur(input)
    click("Clear search")
    expect(note().value).toBe("mobile")
})
test("inline note editing keeps focus and supports Escape, excessive notes never reach the API", async () => {
    await open()
    const input = note()
    fireEvent.focus(input)
    change(input, "😀".repeat(121))
    expect(note()).toBe(input)
    expect(note().getAttribute("aria-invalid")).toBe("true")
    expect(screen.getByText("121/120")).toBeTruthy()
    save()
    expect(calls("PUT")).toHaveLength(0)
    fireEvent.keyDown(input, { key: "Escape" })
    expect(note().value).toBe("home")
    expect(screen.queryByRole("button", { name: "Save and apply" })).toBeNull()
})
test.each(["InvalidEntry:1:note_too_long", "DuplicateEntry:1:0"])(
    "S12 %s highlights submitted rows even when filtered",
    async (code) => {
        await open()
        put = () => refused(code)
        change(note(), "draft")
        change(screen.getByRole("searchbox"), "home")
        save()
        await screen.findByText("Not saved — your draft is kept")
        expect(document.querySelectorAll("[data-row-issue]")).toHaveLength(
            code.startsWith("Duplicate") ? 2 : 1,
        )
        expect(note().value).toBe("draft")
        change(note(), "edit")
        expect(document.querySelector("[data-row-issue]")).toBeNull()
    },
)
test("IP drift refreshes connection fields without replacing the baseline or draft", async () => {
    await open()
    change(note(), "draft")
    put = () => refused("CurrentIPNotIncluded")
    read = () => ok({ ...base, current_ip: "203.0.113.8", enabled: false, entries: [] })
    save()
    await screen.findByText(/not covered by the draft/)
    expect(note().value).toBe("draft")
    expect(screen.getByText("On")).toBeTruthy()
    expect(button("Save and apply").getAttribute("aria-disabled")).toBe("true")
    expect(calls()).toHaveLength(2)
})
test("S13 local validation cannot clear an uncertain write, even after more edits", async () => {
    await open()
    change(note(), "draft")
    put = () => ok({ enabled: true })
    save()
    await screen.findByText("Could not confirm the save")
    change(note(), "x".repeat(121))
    save()
    change(note(), "corrected")
    save()
    expect(calls("PUT")).toHaveLength(1)
    expect(button("Reload latest settings")).toBeTruthy()
})

test.each([true, false])(
    "S13 uncertain PUT blocks retries until read, matching receipt=%s",
    async (same) => {
        await open()
        change(note(), "draft")
        put = () => new Response(null, { status: 502 })
        save()
        await screen.findByText("Could not confirm the save")
        save()
        expect(calls("PUT")).toHaveLength(1)
        expect(button("Save and apply").getAttribute("aria-disabled")).toBe("true")
        read = () => new Response(null, { status: 403 })
        click("Reload latest settings")
        await screen.findByText(/over SSH to recover/)
        read = () =>
            ok(same ? { ...base, entries: [{ cidr: ip, note: "draft" }, base.entries[1]] } : base)
        click("Reload latest settings")
        await screen.findByText(same ? /The save went through/ : /Latest settings loaded/)
        expect(note().value).toBe("draft")
        if (same) expect(screen.queryByRole("button", { name: "Save and apply" })).toBeNull()
        else expect(button("Save and apply").getAttribute("aria-disabled")).toBe("false")
        expect(calls("PUT")).toHaveLength(1)
    },
)

test.each([
    ["enabled", 0],
    ["current_ip_matched", "true"],
    ["current_ip_allowed", 1],
    ["via_trusted_proxy", undefined],
    ["entries", null],
    ["entries", [{}]],
    ["entries", [{ cidr: ip, note: 12 }]],
    ["current_ip", null],
    ["max_entries", 0],
    ["max_note_runes", 2.5],
])("strictly validate %s on both methods", async (field, value) => {
    const signal = new AbortController().signal
    read = put = () => ok({ ...base, [String(field)]: value })
    await expect(getWebAllowlist(signal)).rejects.toMatchObject({ kind: "invalid" })
    await expect(updateWebAllowlist(base, signal)).rejects.toMatchObject({ kind: "invalid" })
})
test.each([
    ["BadRequest", "badRequest"],
    ["TooManyEntries", "tooMany"],
    ["Empty", "empty"],
    ["SaveFailed", "saveFailed"],
    ["CurrentIPUnavailable", "currentIpUnavailable"],
    ["CurrentIPNotIncluded", "currentIpNotIncluded"],
])("parse deterministic rejection %s", (code, kind) => {
    expect(
        parseWebAllowlistError(new ApiResponseError("rejected", "ApiErrorWebAllowlist" + code)),
    ).toEqual({ kind })
})
test("recognizes auth failures, ambiguous responses, invalid and duplicate indices", () => {
    for (const [status, kind] of [
        [401, "sessionExpired"],
        [403, "forbidden"],
        [502, "badGateway"],
        [504, "timeout"],
    ] as const) {
        expect(parseWebAllowlistError(new ApiResponseError("http", "", status))).toEqual({
            kind: status >= 500 ? "unknown" : "maintenance",
            issue: { kind },
        })
    }
    const rejected = (code: string) =>
        parseWebAllowlistError(new ApiResponseError("rejected", code))
    expect(rejected("ApiErrorUnauthorized")).toEqual({
        kind: "maintenance",
        issue: { kind: "sessionExpired" },
    })
    expect(rejected("ApiErrorWebAllowlistInvalidEntry:3:future")).toEqual({
        kind: "invalidEntry",
        index: 3,
        reason: "malformed",
    })
    expect(rejected("ApiErrorWebAllowlistDuplicateEntry:8:2")).toEqual({
        kind: "duplicateEntry",
        index: 8,
        first: 2,
    })
    expect(parseWebAllowlistError(new ApiResponseError("invalid", ""))).toEqual({
        kind: "unknown",
        issue: { kind: "invalid" },
    })
})
