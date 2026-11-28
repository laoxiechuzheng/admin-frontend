import { RESTART_CONFIRMATION_MS, RESTART_POLL_INTERVAL_MS } from "@/api/dashboard-runtime"
import { MAINTENANCE_REQUEST_TIMEOUT_MS } from "@/api/maintenance"
import ServerPage from "@/routes/server"
import SettingsPage from "@/routes/settings"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { SWRConfig } from "swr"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const { auth, updateSettings } = vi.hoisted(() => ({
    auth: { profile: { id: 9, role: 0 }, loading: false },
    updateSettings: vi.fn(),
}))
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }))
vi.mock("@/hooks/useNotfication", () => ({ useNotification: () => ({ notifierGroup: [] }) }))
const fixtureSettings = {
    data: {
        config: {
            site_name: "Fixture",
            language: "en-US",
            user_template: "user-dist",
            cover: 1,
            ip_change_notification_group_id: 0,
        },
        frontend_templates: [],
    },
    mutate: vi.fn(),
}
vi.mock("@/hooks/useSetting", () => ({ default: () => fixtureSettings }))
vi.mock("@/api/settings", () => ({ updateSettings }))

const uuidA = "11111111-1111-4111-8111-111111111111"
const uuidB = "22222222-2222-4222-8222-222222222222"
const newUUID = "33333333-3333-4333-8333-333333333333"
const previous = "abcd4444-4444-4444-8444-444444444444"
const next = "55555555-5555-4555-8555-555555555555"
const servers = [
    { id: 11, name: "Fixture Alpha", uuid: uuidA },
    { id: 22, name: "Fixture Beta", uuid: uuidB },
].map((record) => ({ ...record, host: {}, geoip: {}, state: {}, display_index: 0 }))

const fetchMock = vi.fn<typeof fetch>()
const ok = (data: unknown, status = 200) => Response.json({ success: true, data }, { status })
// 模拟 Go CommonResponse 对零值 success:false 的省略。
const rejection = (error: string) => Response.json({ error })
const runtime = (
    instance_id = previous,
    restarting = false,
    restart_supported = true,
    status = 200,
) => ok({ instance_id, restarting, restart_supported }, status)
const uuid = (
    value = uuidB,
    pending_restart = false,
    active_uuid = pending_restart ? uuidB : value,
) => ok({ uuid: value, active_uuid, pending_restart })
const configPath = "/api/v1/server/config/22"
const uuidPath = "/api/v1/server/22/uuid"
const runtimePath = "/api/v1/dashboard/runtime"
const restartPath = "/api/v1/dashboard/restart"
const requests = (url: string, method = "GET") =>
    fetchMock.mock.calls.filter(([path, init]) => path === url && init?.method === method)

function serve(handler: (path: string, init: RequestInit) => Response | Promise<Response>) {
    fetchMock.mockImplementation(async (path, init = {}) => {
        if (path === "/api/v1/server") return ok(servers)
        if (path === "/api/v1/refresh-token") return ok(null)
        return handler(String(path), init)
    })
}

function renderPage(page: React.ReactNode) {
    return render(
        <MemoryRouter>
            <SWRConfig value={{ provider: () => new Map() }}>{page}</SWRConfig>
        </MemoryRouter>,
    )
}

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => {
        resolve = done
    })
    return { promise, resolve }
}

async function openRow(name: string) {
    const row = (await screen.findByText(name)).closest("tr")!
    fireEvent.pointerDown(within(row).getByRole("button", { name: "More actions" }), {
        button: 0,
        ctrlKey: false,
    })
    return screen.getByRole("menu")
}

function openMaintenance() {
    fireEvent.click(screen.getByRole("button", { name: "Dashboard maintenance" }))
    return within(screen.getByRole("alertdialog"))
}

async function flush() {
    await act(async () => {})
}

beforeEach(() => {
    auth.profile.role = 0
    auth.loading = false
    fetchMock.mockReset()
    updateSettings.mockReset()
    vi.stubGlobal("fetch", fetchMock)
    document.cookie = "nz-csrf=fixture-csrf; Path=/"
})

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.cookie = "nz-csrf=; Max-Age=0; Path=/"
})

test("the row action is absent for members and during auth loading; settings maintenance stays behind the admin gate", async () => {
    serve(async () => {
        throw new Error("Unexpected maintenance request")
    })
    auth.profile.role = 1
    const page = renderPage(<ServerPage />)
    expect(
        within(await openRow("Fixture Beta")).queryByRole("menuitem", { name: "Replace UUID" }),
    ).toBeNull()
    page.unmount()

    auth.profile.role = 0
    auth.loading = true
    const loading = renderPage(<ServerPage />)
    expect(
        within(await openRow("Fixture Beta")).queryByRole("menuitem", { name: "Replace UUID" }),
    ).toBeNull()
    loading.unmount()

    auth.profile.role = 1
    auth.loading = false
    renderPage(<SettingsPage />)
    expect(screen.queryByRole("button", { name: "Dashboard maintenance" })).toBeNull()
    expect(requests(uuidPath)).toHaveLength(0)
    expect(requests(runtimePath)).toHaveLength(0)
})

test("selects the exact row, waits for persisted state, defaults to Cancel, and sends nothing when cancelled", async () => {
    const response = deferred<Response>()
    serve(() => response.promise)
    renderPage(<ServerPage />)
    const menu = await openRow("Fixture Beta")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Replace UUID" }))
    const dialog = within(
        screen.getByRole("alertdialog", { name: "Replace UUID · Fixture Beta (#22)" }),
    )
    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
        name: "Generate and save UUID",
    })
    const cancel = dialog.getByRole("button", { name: "Cancel" })
    expect(document.activeElement).toBe(cancel)
    expect(confirm.disabled).toBe(true)
    expect(requests(uuidPath)).toHaveLength(1)
    expect(requests("/api/v1/server/11/uuid")).toHaveLength(0)
    fireEvent.click(confirm)
    expect(requests(uuidPath, "POST")).toHaveLength(0)
    await act(async () => response.resolve(uuid()))
    expect(dialog.getByText(uuidB)).toBeTruthy()
    fireEvent.click(cancel)
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(requests(uuidPath, "POST")).toHaveLength(0)
    await waitFor(() =>
        expect(document.activeElement).toBe(
            within(screen.getByText("Fixture Beta").closest("tr")!).getByRole("button", {
                name: "More actions",
            }),
        ),
    )
})

test("saves exactly once, keeps the active table UUID and displays a copyable pending UUID on reopen", async () => {
    const heldPost = deferred<Response>()
    let saved = false
    const clipboard = vi.fn().mockResolvedValue(undefined)
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: clipboard },
    })
    try {
        serve((_path, init) =>
            init.method === "POST" ? heldPost.promise : saved ? uuid(newUUID, true) : uuid(),
        )
        renderPage(<ServerPage />)
        fireEvent.click(
            within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
        )
        const dialog = within(screen.getByRole("alertdialog"))
        await dialog.findByText(uuidB)
        const confirm = dialog.getByRole("button", { name: "Generate and save UUID" })
        act(() => {
            fireEvent.click(confirm)
            fireEvent.click(confirm)
        })
        expect(dialog.getByText("Saving the replacement UUID…")).toBeTruthy()
        expect(requests(uuidPath, "POST")).toHaveLength(1)
        const [, init] = requests(uuidPath, "POST")[0]
        expect(JSON.parse(String(init?.body))).toEqual({ confirm: true, expected_uuid: uuidB })
        expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("fixture-csrf")
        expect(new Headers(requests(uuidPath)[0][1]?.headers).has("X-CSRF-Token")).toBe(false)
        saved = true
        await act(async () => heldPost.resolve(uuid(newUUID, true)))
        expect(dialog.getByText("Saved, pending restart")).toBeTruthy()
        expect(dialog.getByText(uuidB)).toBeTruthy()
        expect(dialog.getByText(newUUID)).toBeTruthy()
        expect(dialog.queryByRole("button", { name: "Generate and save UUID" })).toBeNull()
        await act(async () =>
            fireEvent.click(dialog.getByRole("button", { name: "Copy: Saved new UUID" })),
        )
        expect(clipboard).toHaveBeenCalledWith(newUUID)
        fireEvent.click(dialog.getByRole("button", { name: "Close" }))
        expect(
            within(screen.getByText("Fixture Beta").closest("tr")!).getByText(uuidB),
        ).toBeTruthy()
        expect(screen.queryByText(newUUID)).toBeNull()
        fireEvent.click(
            within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
        )
        expect(await screen.findByText("Saved, pending restart")).toBeTruthy()
        expect(requests(uuidPath)).toHaveLength(2)
        expect(requests(uuidPath, "POST")).toHaveLength(1)
    } finally {
        if (original) Object.defineProperty(navigator, "clipboard", original)
        else Reflect.deleteProperty(navigator, "clipboard")
    }
})

test("configuration finishes loading outside the unmounted row menu, stays editable and restores focus", async () => {
    const response = deferred<Response>()
    serve(() => response.promise)
    renderPage(<ServerPage />)
    const menu = await openRow("Fixture Beta")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Config" }))
    await waitFor(() => expect(menu.isConnected).toBe(false))
    expect(requests(configPath)).toHaveLength(1)
    await act(async () =>
        response.resolve(ok(JSON.stringify({ report_delay: 1, ip_report_period: 30 }))),
    )
    const dialog = within(await screen.findByRole("dialog", { name: "Edit Server Config" }))
    const delay = dialog.getByRole<HTMLInputElement>("spinbutton", { name: "report_delay" })
    expect(delay.value).toBe("1")
    fireEvent.change(delay, { target: { value: "2" } })
    expect(delay.value).toBe("2")
    expect(requests("/api/v1/server/config", "POST")).toHaveLength(0)
    fireEvent.click(within(delay.closest("form")!).getByRole("button", { name: "Close" }))
    const trigger = within(screen.getByText("Fixture Beta").closest("tr")!).getByRole("button", {
        name: "More actions",
    })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(screen.queryByRole("dialog")).toBeNull()
})

test("configuration save retains the selected server ID and serializes existing fields", async () => {
    serve((path, init) => {
        if (path === configPath && init.method === "GET") {
            return ok(
                JSON.stringify({
                    report_delay: 1,
                    ip_report_period: 30,
                    nic_allowlist: { eth0: true },
                    hard_drive_partition_allowlist: ["/"],
                }),
            )
        }
        if (path === "/api/v1/server/config" && init.method === "POST") return ok({ success: [22] })
        throw new Error("Unexpected configuration request")
    })
    renderPage(<ServerPage />)
    fireEvent.click(within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Config" }))
    const dialog = within(await screen.findByRole("dialog", { name: "Edit Server Config" }))
    fireEvent.change(dialog.getByRole("spinbutton", { name: "report_delay" }), {
        target: { value: "2" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "Submit" }))
    await waitFor(() => expect(requests("/api/v1/server/config", "POST")).toHaveLength(1))
    const [, init] = requests("/api/v1/server/config", "POST")[0]
    const payload = JSON.parse(String(init?.body))
    expect(payload.servers).toEqual([22])
    expect(JSON.parse(payload.config)).toMatchObject({
        report_delay: 2,
        ip_report_period: 30,
        nic_allowlist: { eth0: true },
        hard_drive_partition_allowlist: ["/"],
    })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})

test("a stale table UUID is never shown as the active binding and an applied binding has only one value", async () => {
    const active = "66666666-6666-4666-8666-666666666666"
    let pending = true
    serve(() => (pending ? uuid(newUUID, true, active) : uuid(newUUID)))
    renderPage(<ServerPage />)
    fireEvent.click(
        within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
    )
    const dialog = within(screen.getByRole("alertdialog"))
    expect(await dialog.findByText("Saved, pending restart")).toBeTruthy()
    expect(dialog.getByText(active)).toBeTruthy()
    expect(dialog.getByText(newUUID)).toBeTruthy()
    expect(dialog.queryByText(uuidB)).toBeNull()
    fireEvent.click(dialog.getByRole("button", { name: "Close" }))
    expect(within(screen.getByText("Fixture Beta").closest("tr")!).getByText(uuidB)).toBeTruthy()
    pending = false
    fireEvent.click(
        within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
    )
    const reopened = within(screen.getByRole("alertdialog"))
    expect(await reopened.findByText("Current UUID")).toBeTruthy()
    expect(reopened.getAllByText(newUUID)).toHaveLength(1)
    expect(reopened.queryByText("Saved, pending restart")).toBeNull()
    expect(requests(uuidPath, "POST")).toHaveLength(0)
})

test.each([
    { uuid: uuidB, pending_restart: false },
    { uuid: uuidB, active_uuid: "invalid", pending_restart: false },
    { uuid: uuidB, active_uuid: uuidB, pending_restart: true },
    { uuid: newUUID, active_uuid: uuidB, pending_restart: false },
])("invalid active/persisted UUID snapshot cannot enable mutation: %j", async (binding) => {
    serve(() => ok(binding))
    renderPage(<ServerPage />)
    fireEvent.click(
        within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
    )
    const dialog = within(screen.getByRole("alertdialog"))
    expect(await dialog.findByText("Could not read the UUID.")).toBeTruthy()
    expect(dialog.queryByRole("button", { name: "Generate and save UUID" })).toBeNull()
    expect(dialog.queryByText(uuidB)).toBeNull()
    expect(requests(uuidPath, "POST")).toHaveLength(0)
})

test("a rotation response with an unexpected active UUID does not claim the save succeeded", async () => {
    serve((_path, init) => (init.method === "POST" ? uuid(newUUID, true, uuidA) : uuid()))
    renderPage(<ServerPage />)
    fireEvent.click(
        within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
    )
    const dialog = within(screen.getByRole("alertdialog"))
    await dialog.findByText(uuidB)
    fireEvent.click(dialog.getByRole("button", { name: "Generate and save UUID" }))
    expect(await dialog.findByText(/Could not confirm the save/)).toBeTruthy()
    expect(dialog.queryByText("Saved, pending restart")).toBeNull()
    expect(requests(uuidPath, "POST")).toHaveLength(1)
})

test("reports a UUID POST rejection and only retries by explicitly reading state", async () => {
    serve((_path, init) =>
        init.method === "POST" ? rejection("server UUID or ownership changed") : uuid(),
    )
    renderPage(<ServerPage />)
    fireEvent.click(
        within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
    )
    const dialog = within(screen.getByRole("alertdialog"))
    await dialog.findByText(uuidB)
    fireEvent.click(dialog.getByRole("button", { name: "Generate and save UUID" }))
    expect(await dialog.findByText("The UUID was not changed by this request.")).toBeTruthy()
    expect(dialog.getByText("server UUID or ownership changed")).toBeTruthy()
    expect(dialog.queryByRole("button", { name: "Generate and save UUID" })).toBeNull()
    fireEvent.click(dialog.getByRole("button", { name: "Read UUID again" }))
    await dialog.findByText(uuidB)
    expect(requests(uuidPath)).toHaveLength(2)
    expect(requests(uuidPath, "POST")).toHaveLength(1)
})

test("the UUID copy icon only confirms success and offers manual copy when both clipboard methods fail", async () => {
    serve(() => uuid(newUUID, true))
    const clipboard = vi
        .fn()
        .mockRejectedValue(new DOMException("fixture denied", "NotAllowedError"))
    const fallback = vi.fn().mockReturnValue(false)
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    const originalExec = Object.getOwnPropertyDescriptor(document, "execCommand")
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: clipboard },
    })
    Object.defineProperty(document, "execCommand", { configurable: true, value: fallback })
    try {
        renderPage(<ServerPage />)
        fireEvent.click(
            within(await openRow("Fixture Beta")).getByRole("menuitem", { name: "Replace UUID" }),
        )
        const dialog = within(screen.getByRole("alertdialog"))
        const value = await dialog.findByText(newUUID)
        const button = dialog.getByRole("button", { name: "Copy: Saved new UUID" })
        fireEvent.click(button)
        expect((await dialog.findByRole("alert")).textContent).toContain(
            "Select the value and copy it manually.",
        )
        expect(fallback).toHaveBeenCalledWith("copy")
        expect(button.querySelector("svg.lucide-clipboard")).not.toBeNull()
        expect(button.querySelector("svg.lucide-check")).toBeNull()
        expect(value.classList.contains("select-all")).toBe(true)

        const success = deferred<void>()
        clipboard.mockImplementationOnce(() => success.promise)
        fireEvent.click(button)
        expect(button.querySelector("svg.lucide-check")).toBeNull()
        await act(async () => success.resolve())
        expect(button.querySelector("svg.lucide-check")).not.toBeNull()
        expect(dialog.queryByRole("alert")).toBeNull()
    } finally {
        consoleError.mockRestore()
        if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard)
        else Reflect.deleteProperty(navigator, "clipboard")
        if (originalExec) Object.defineProperty(document, "execCommand", originalExec)
        else Reflect.deleteProperty(document, "execCommand")
    }
})

test("settings maintenance starts no request on mount or save, and cancel and unsupported runtime cannot restart", async () => {
    let supported = true
    serve(() => runtime(previous, false, supported))
    updateSettings.mockResolvedValue(undefined)
    renderPage(<SettingsPage />)
    expect(requests(runtimePath)).toHaveLength(0)
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })))
    expect(updateSettings).toHaveBeenCalledTimes(1)
    expect(requests(runtimePath)).toHaveLength(0)
    const first = openMaintenance()
    const cancel = first.getByRole("button", { name: "Cancel" })
    expect(document.activeElement).toBe(cancel)
    await flush()
    fireEvent.click(cancel)
    expect(requests(restartPath, "POST")).toHaveLength(0)

    supported = false
    const dialog = openMaintenance()
    expect(await dialog.findByText(/this deployment cannot restart/)).toBeTruthy()
    expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: "Restart dashboard" }).disabled,
    ).toBe(true)
    expect(requests(restartPath, "POST")).toHaveLength(0)
    expect(updateSettings).toHaveBeenCalledTimes(1)
})

test("accepted restart waits through old instance, 502, disconnect, bad ID and a starting new instance", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    const receipt = deferred<Response>()
    const observations = [
        () => runtime(previous.toUpperCase()),
        () => new Response(null, { status: 502 }),
        () => {
            throw new TypeError("fixture connection lost")
        },
        () => runtime(" "),
        () => runtime(next, true),
        () => runtime(next),
    ]
    let runtimeCalls = 0
    serve((path) =>
        path === restartPath
            ? receipt.promise
            : runtimeCalls++ === 0
              ? runtime()
              : observations.shift()!(),
    )
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    const action = dialog.getByRole("button", { name: "Restart dashboard" })
    act(() => {
        fireEvent.click(action)
        fireEvent.click(action)
    })
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(updateSettings).not.toHaveBeenCalled()
    const [, init] = requests(restartPath, "POST")[0]
    expect(JSON.parse(String(init?.body))).toEqual({
        confirm: true,
        expected_instance_id: previous,
    })
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("fixture-csrf")
    await act(async () => receipt.resolve(runtime(previous, true, true, 202)))
    expect(dialog.getByText(/still the previous instance/)).toBeTruthy()
    for (const message of [/HTTP 502/, /unreachable/, /invalid or incomplete/, /not ready yet/]) {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RESTART_POLL_INTERVAL_MS)
        })
        expect(dialog.getByText(message)).toBeTruthy()
        expect(dialog.queryByText("Dashboard recovery confirmed")).toBeNull()
    }
    await act(async () => {
        await vi.advanceTimersByTimeAsync(RESTART_POLL_INTERVAL_MS)
    })
    expect(dialog.getByText("Dashboard recovery confirmed")).toBeTruthy()
    expect(requests(runtimePath)).toHaveLength(7)
    expect(requests(runtimePath).every(([, options]) => options?.cache === "no-store")).toBe(true)
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1)
})

test("a lost POST receipt is never resent and only a new ready instance can confirm recovery", async () => {
    let reads = 0
    serve((path) => {
        if (path === restartPath) throw new TypeError("fixture response lost")
        return ++reads === 1 ? runtime() : runtime(next)
    })
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    expect(
        await dialog.findByText(
            /restart acknowledgement was not received, but a new dashboard instance is ready/,
        ),
    ).toBeTruthy()
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(requests(runtimePath)).toHaveLength(2)
})

test("explicit restart rejection must not start verification or automatically POST again", async () => {
    serve((path) =>
        path === restartPath
            ? rejection("dashboard instance changed; refresh and try again")
            : runtime(),
    )
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    expect(await dialog.findByText("The restart request was rejected.")).toBeTruthy()
    expect(requests(runtimePath)).toHaveLength(1)
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(dialog.queryByText("Dashboard recovery confirmed")).toBeNull()
})

test("ongoing storage maintenance asks the administrator to wait, without queuing a retry", async () => {
    serve((path) =>
        path === restartPath ? rejection("ApiErrorStorageMaintenanceRunning") : runtime(),
    )
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    expect(await dialog.findByText(/Storage maintenance is running/)).toBeTruthy()
    expect(dialog.getByRole("button", { name: /check runtime/i })).toBeTruthy()
    expect(requests(runtimePath)).toHaveLength(1)
    expect(requests(restartPath, "POST")).toHaveLength(1)
})

test("expired session stops read-only recovery without claiming success", async () => {
    let calls = 0
    serve((path) =>
        path === restartPath
            ? runtime(previous, true, true, 202)
            : ++calls === 1
              ? runtime()
              : rejection("ApiErrorUnauthorized"),
    )
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    expect(await dialog.findByText(/session has expired/)).toBeTruthy()
    expect(dialog.getByText("Dashboard restart not confirmed")).toBeTruthy()
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(requests(runtimePath)).toHaveLength(2)
})

test("an HTTP 403 role loss stops restart verification rather than accepting a later ready instance", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    let reads = 0
    serve((path) => {
        if (path === restartPath) return runtime(previous, true, true, 202)
        if (++reads === 1) return runtime()
        if (reads === 2)
            return Response.json(
                { error: "ApiErrorForbidden: administrator role required" },
                { status: 403 },
            )
        return runtime(next)
    })
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    await flush()
    expect(dialog.getByText("Dashboard restart not confirmed")).toBeTruthy()
    expect(dialog.getByText(/This request was not authorized/)).toBeTruthy()
    await act(async () => {
        await vi.advanceTimersByTimeAsync(RESTART_CONFIRMATION_MS)
    })
    expect(requests(runtimePath)).toHaveLength(2)
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(dialog.queryByText("Dashboard recovery confirmed")).toBeNull()
})

test("request timeout and old HTTP 200 responses end with unconfirmed, not success", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
    serve((path, init) => {
        if (path === restartPath) {
            return new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
                    once: true,
                })
            })
        }
        return runtime()
    })
    renderPage(<SettingsPage />)
    const dialog = openMaintenance()
    await flush()
    fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
    await act(async () => {
        await vi.advanceTimersByTimeAsync(MAINTENANCE_REQUEST_TIMEOUT_MS)
    })
    expect(dialog.getByText(/request timed out before a valid response/)).toBeTruthy()
    expect(dialog.getByText(/still the previous instance/)).toBeTruthy()
    await act(async () => {
        await vi.advanceTimersByTimeAsync(RESTART_CONFIRMATION_MS)
    })
    expect(dialog.getByText("Dashboard restart not confirmed")).toBeTruthy()
    expect(dialog.getByText(/check timed out/)).toBeTruthy()
    expect(dialog.queryByText("Dashboard recovery confirmed")).toBeNull()
    expect(requests(restartPath, "POST")).toHaveLength(1)
    expect(requests(runtimePath).length).toBeGreaterThan(2)
    expect(requests(runtimePath).length).toBeLessThan(45)
})

test.each(["close", "unmount"])(
    "%s aborts an in-flight GET with no subsequent poll or POST",
    async (action) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
        let reads = 0
        let checkSignal: AbortSignal | undefined
        serve((path, init) => {
            if (path === restartPath) return runtime(previous, true, true, 202)
            if (++reads === 1) return runtime()
            checkSignal = init.signal ?? undefined
            return new Promise<Response>((_resolve, reject) => {
                checkSignal?.addEventListener("abort", () => reject(checkSignal?.reason), {
                    once: true,
                })
            })
        })
        const page = renderPage(<SettingsPage />)
        const dialog = openMaintenance()
        await flush()
        fireEvent.click(dialog.getByRole("button", { name: "Restart dashboard" }))
        await flush()
        expect(checkSignal?.aborted).toBe(false)
        if (action === "close")
            fireEvent.click(dialog.getByRole("button", { name: "Stop checking" }))
        else page.unmount()
        expect(checkSignal?.aborted).toBe(true)
        await act(async () => {
            await vi.advanceTimersByTimeAsync(
                RESTART_CONFIRMATION_MS + MAINTENANCE_REQUEST_TIMEOUT_MS,
            )
        })
        expect(screen.queryByRole("alertdialog")).toBeNull()
        expect(requests(runtimePath)).toHaveLength(2)
        expect(requests(restartPath, "POST")).toHaveLength(1)
    },
)
