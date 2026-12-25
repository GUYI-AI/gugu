// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"

type Bus = { owner: string; event: string; listener: () => void }
const { buses, reads, experts } = vi.hoisted(() => ({ buses: [] as Bus[], reads: { count: 0 }, experts: [] as Record<string, unknown>[] }))
vi.mock("../../../../apps/desktop/src/lib/connection", () => ({
  listenAccount: (owner: string, event: string, listener: () => void) => { buses.push({ owner, event, listener }); return () => {} },
}))
vi.mock("../../../../apps/desktop/src/lib/supabase", () => ({
  dataClient: { schema: () => ({ from: (table: string) => ({ select: () => table === "experts"
    ? { not: () => ({ is: () => ({ order: () => ({ order: () => ({ abortSignal: async () => { reads.count += 1; return { data: experts.map((row) => ({ ...row })), error: null } } }) }) }) }) }
    : { abortSignal: async () => ({ data: [], error: null }) } }) }) },
}))

const { followRendererSession, queryClient, readToldAgain } = await import("../../../../apps/desktop/src/lib/replica")
const { expertCatalog } = await import("../../../../apps/desktop/src/lib/experts")
const OWNER = "expert-owner"
const row = (id: string) => ({ id, kind: "expert", name: id, profession: "p", category: "data_ai", description: "d", tags: [], quick_prompts: [],
  summary: null, avatar: null, team_lead_id: null, team_member_ids: [], market_id: null, market_version: null, localized: {} })
const settled = () => vi.waitFor(() => expect(expertCatalog.isFetching()).toBe(false))

beforeEach(() => {
  followRendererSession("SIGNED_OUT", null)
  queryClient.clear()
  localStorage.clear()
  buses.length = 0; reads.count = 0; experts.length = 0
})

describe("expert catalog: the signal tier", () => {
  it("an expert_changed on the account bus reads the catalog again, so an expert saved elsewhere shows without a reload", async () => {
    followRendererSession("SIGNED_IN", OWNER)
    const release = expertCatalog.hold()
    await vi.waitFor(() => expect(expertCatalog.peek().state).toBe("value"))
    expect(buses.map(({ owner, event }) => [owner, event])).toEqual([[OWNER, "expert_changed"]])
    expect(reads.count).toBe(1)

    experts.push(row("saved-by-an-agent"))
    buses[0].listener()
    await vi.waitFor(() => expect(expertCatalog.peek()).toMatchObject({ state: "value", value: { experts: [{ id: "saved-by-an-agent" }] } }))
    expect(reads.count).toBe(2)
    release()
  })

  it("the account's pushes stand again (one may have been missed): read once; the log or the link being back reads nothing", async () => {
    followRendererSession("SIGNED_IN", OWNER)
    const release = expertCatalog.hold()
    await vi.waitFor(() => expect(expertCatalog.peek().state).toBe("value"))
    await readToldAgain("log")
    await readToldAgain(undefined)
    await settled()
    expect(reads.count).toBe(1)
    await readToldAgain("events")
    expect(reads.count).toBe(2)
    buses[0].listener()
    await vi.waitFor(() => expect(reads.count).toBe(3))
    release()
  })
})
