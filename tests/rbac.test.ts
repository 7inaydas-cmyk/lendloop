import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { day, people, setup, toolInput } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function scene() {
  const s = setup();
  const [alice, bob, carol] = await people(s, "alice", "bob", "carol");
  const toolId = await alice.mutation(api.tools.create, toolInput);
  return { ...s, alice, bob, carol, toolId };
}

describe("listings", () => {
  it("lets only the owner edit a listing", async () => {
    const { alice, bob, toolId } = await scene();
    await expect(bob.mutation(api.tools.update, { toolId, ...toolInput, name: "Hijacked" })).rejects.toThrow(/own listings/);
    await alice.mutation(api.tools.update, { toolId, ...toolInput, name: "Renamed" });
    const mine = await alice.query(api.tools.listMine, {});
    expect(mine[0].name).toBe("Renamed");
  });

  it("lets only the owner delete a listing", async () => {
    const { alice, bob, toolId } = await scene();
    await expect(bob.mutation(api.tools.remove, { toolId })).rejects.toThrow(/own listings/);
    await alice.mutation(api.tools.remove, { toolId });
    expect(await alice.query(api.tools.listMine, {})).toHaveLength(0);
  });

  it("rejects anonymous callers and invalid input", async () => {
    const { t, alice } = await scene();
    await expect(t.mutation(api.tools.create, toolInput)).rejects.toThrow(/signed in/);
    await expect(alice.mutation(api.tools.create, { ...toolInput, category: "weapons" })).rejects.toThrow(/category/);
  });

  it("does not let a client choose the owner", async () => {
    const { alice, bob } = await scene();
    // ownerId is not an accepted argument, so Convex rejects it outright.
    await expect(
      bob.mutation(api.tools.create, { ...toolInput, ownerId: "x" } as never),
    ).rejects.toThrow();
    expect(await alice.query(api.tools.listMine, {})).toHaveLength(1);
  });
});

describe("requests", () => {
  it("blocks approving a request on someone else's tool", async () => {
    const { alice, bob, carol, toolId } = await scene();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(3) });
    await expect(carol.mutation(api.loans.respond, { loanId, decision: "approve" })).rejects.toThrow(/not found/);
    await expect(bob.mutation(api.loans.respond, { loanId, decision: "approve" })).rejects.toThrow(/not found/);
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
  });

  it("only shows requests to the two people involved", async () => {
    const { alice, bob, carol, toolId } = await scene();
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(3) });
    expect(await bob.query(api.loans.listMine, {})).toHaveLength(1);
    expect(await alice.query(api.loans.listIncoming, {})).toHaveLength(1);
    expect(await carol.query(api.loans.listMine, {})).toHaveLength(0);
    expect(await carol.query(api.loans.listIncoming, {})).toHaveLength(0);
    expect(await bob.query(api.loans.listIncoming, {})).toHaveLength(0);
  });

  it("only lets the lender mark a loan returned", async () => {
    const { alice, bob, toolId } = await scene();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(2) });
    await alice.mutation(api.loans.respond, { loanId, decision: "approve" });
    await expect(bob.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/not found/);
    await alice.mutation(api.loans.markReturned, { loanId });
    expect((await bob.query(api.loans.listMine, {}))[0].status).toBe("returned");
  });
});

describe("admin", () => {
  it("cannot be reached by regular users", async () => {
    const { alice, toolId, bob } = await scene();
    await expect(alice.query(api.loans.listAll, {})).rejects.toThrow(/Admin/);
    await expect(alice.query(api.users.listForAdmin, {})).rejects.toThrow(/Admin/);
    await expect(alice.query(api.automation.recentEvents, {})).rejects.toThrow(/Admin/);
    const bobUser = (await bob.query(api.users.me, {}))!;
    await expect(alice.mutation(api.users.setTrustedLender, { userId: bobUser.id, trusted: true })).rejects.toThrow(/Admin/);
    await expect(bob.mutation(api.tools.remove, { toolId })).rejects.toThrow();
  });

  it("is granted only by the internal setRole mutation", async () => {
    const { t, as, alice } = await scene();
    const admin = as("root");
    await admin.mutation(api.users.store, {});
    expect((await admin.query(api.users.me, {}))!.role).toBe("user");
    await t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });
    expect((await admin.query(api.users.me, {}))!.role).toBe("admin");
    // store() on a later sign-in must not reset the role.
    await admin.mutation(api.users.store, {});
    expect((await admin.query(api.users.me, {}))!.role).toBe("admin");
    expect(await alice.query(api.users.me, {})).toMatchObject({ role: "user" });
  });

  it("can remove any listing, see all loans and mark a trusted lender", async () => {
    const { t, as, alice, bob, toolId } = await scene();
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    const admin = as("root");
    await admin.mutation(api.users.store, {});
    await t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });

    expect(await admin.query(api.loans.listAll, {})).toHaveLength(1);

    const aliceUser = (await alice.query(api.users.me, {}))!;
    await admin.mutation(api.users.setTrustedLender, { userId: aliceUser.id, trusted: true });
    expect((await alice.query(api.users.me, {}))!.trustedLender).toBe(true);
    expect((await bob.query(api.tools.listAll, {}))[0].ownerTrusted).toBe(true);

    await admin.mutation(api.tools.remove, { toolId });
    expect(await alice.query(api.tools.listMine, {})).toHaveLength(0);
    // The open request was cancelled, not orphaned.
    expect((await admin.query(api.loans.listAll, {}))[0].status).toBe("cancelled");
  });

  it("does not let an admin edit someone else's listing", async () => {
    const { t, as, toolId } = await scene();
    const admin = as("root");
    await admin.mutation(api.users.store, {});
    await t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });
    await expect(admin.mutation(api.tools.update, { toolId, ...toolInput, name: "x1" })).rejects.toThrow(/own listings/);
  });
});
