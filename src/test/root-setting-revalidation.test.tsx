import { ApiResponseError } from "@/api/api"
import Root from "@/routes/root"
import { cleanup, render, screen } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const settings = vi.hoisted(() => ({ current: { data: undefined, error: undefined } as { data?: object; error?: Error } }))
vi.mock("@/hooks/useSetting", () => ({ default: () => settings.current }))
vi.mock("@/hooks/useMainStore", () => ({ useMainStore: () => undefined }))
vi.mock("@/components/app-shell", () => ({ AppShell: () => null }))
vi.mock("@/components/theme-provider", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }))
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }))
vi.mock("@/lib/inject", () => ({ InjectContext: vi.fn() }))

beforeEach(() => {
    settings.current = { data: { config: { site_name: "fixture" } } }
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

function mountRoot() {
    const router = createMemoryRouter([
        {
            path: "/",
            element: <Root />,
            errorElement: <div role="alert">Settings error boundary</div>,
            children: [{ index: true, element: <div role="status">Restart progress stays mounted</div> }],
        },
    ])
    const ui = () => <RouterProvider router={router} />
    const { rerender } = render(ui())
    return () => rerender(ui())
}

test.each([
    new ApiResponseError("http", "Bad Gateway", 502),
    new ApiResponseError("http", "Service Unavailable", 503),
    new TypeError("Failed to fetch"),
])("preserves the mounted page during a transient setting refresh: %s", (error) => {
    const refresh = mountRoot()
    const original = screen.getByRole("status")
    settings.current = { ...settings.current, error }
    refresh()
    expect(screen.getByRole("status")).toBe(original)
    expect(screen.queryByRole("alert")).toBeNull()
})

test.each([
    new ApiResponseError("http", "Forbidden", 403),
    new ApiResponseError("rejected", "ApiErrorUnauthorized"),
    new ApiResponseError("invalid", "Invalid response"),
])("still fails closed for a non-transient setting error: %s", (error) => {
    settings.current.error = error
    mountRoot()
    expect(screen.getByRole("alert").textContent).toBe("Settings error boundary")
    expect(screen.queryByRole("status")).toBeNull()
})

test("a cold load with an upstream failure still shows the error boundary", () => {
    settings.current = { error: new ApiResponseError("http", "Bad Gateway", 502) }
    mountRoot()
    expect(screen.getByRole("alert").textContent).toBe("Settings error boundary")
})
