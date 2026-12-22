import { describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { people, setup } from "./helpers";

describe("a profile with no email address", () => {
  it("is visible to the person and to the admin", async () => {
    const s = setup();
    const [admin] = await people(s, "root");
    await s.t.mutation(internal.users.setRole, { clerkId: "root", role: "admin" });
    // What a default Clerk session token looks like: a subject and no email claim.
    const bare = s.t.withIdentity({ subject: "bare" });
    await bare.mutation(api.users.store, {});

    expect(await bare.query(api.users.me, {})).toMatchObject({ missingEmail: true });
    expect(await admin.query(api.users.me, {})).toMatchObject({ missingEmail: false });
    const listed = await admin.query(api.users.listForAdmin, {});
    expect(listed.map((u) => u.missingEmail)).toEqual([false, true]);
  });
});

it("treats an empty name in the token as no name", async () => {
  const { t } = setup();
  const client = t.withIdentity({ subject: "nameless", name: "", email: "n@example.test" });
  await client.mutation(api.users.store, {});
  expect((await client.query(api.users.me, {}))?.name).toBeNull();
});
