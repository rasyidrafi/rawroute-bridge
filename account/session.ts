// Only allow the read operations observed on the provider's own dashboard.
// Dynamic IDs are bound to the selected upstream workspace before use.
export class SessionRejected extends Error {}
export async function sessionJSON(url: string, cookie: string, fetcher: typeof fetch, options: { post?: boolean; workspace?: string } = {}): Promise<unknown> {
  const endpoint = new URL(url)
  const { origin, pathname } = endpoint
  const longcat = origin === "https://longcat.ai" && pathname === "/api/pay/quota/metering/token-packs/summary"
  const muse = origin === "https://dev.meta.ai" && /^\/api\/portal\/teams\/\d+\/subscription-quota$/.test(pathname)
  const design = origin === "https://amr-api.open-design.ai" && (
    pathname === "/api/v1/workspaces/current" ||
    (options.workspace && /^[A-Za-z0-9_-]+$/.test(options.workspace) && (
      pathname === "/api/v1/billing/summary" ||
      pathname.startsWith("/api/v1/workspaces/" + options.workspace + "/") &&
      /^\/api\/v1\/workspaces\/[\w-]+\/(billing\/(snapshot|coding-plan-usage|team-subscription)|wallet\/balance)$/.test(pathname)
    )))
  if ((!longcat && !muse && !design) || longcat !== !!options.post || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !cookie || /[\r\n]/.test(cookie) || (options.workspace && !design))
    throw new Error("Unsupported dashboard request")
  const headers: Record<string, string> = { accept: "application/json", cookie }
  if (longcat) headers["content-type"] = "application/json"
  if (options.workspace) headers["x-vela-workspace-id"] = options.workspace
  const response = await fetcher(endpoint.href, {
    headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(3000),
    ...(longcat && { method: "POST", body: "{}" }),
  })
  if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400) ||
      response.headers.get("content-type")?.includes("text/html")) throw new SessionRejected()
  if (!response.ok) throw new Error("Dashboard read failed")
  return response.json()
}
