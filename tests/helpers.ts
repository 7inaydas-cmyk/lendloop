import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { todayIso } from "../convex/lib/dates";

export const modules = import.meta.glob("../convex/**/*.ts");

export function setup() {
  const t = convexTest(schema, modules);
  const as = (subject: string, name = subject) =>
    t.withIdentity({ subject, name, email: `${subject}@example.test` });
  return { t, as };
}

export type Setup = ReturnType<typeof setup>;

export function day(offset: number): string {
  return todayIso(Date.now() + offset * 86_400_000);
}

export const toolInput = {
  name: "Cordless drill",
  category: "power tools",
  condition: "good",
  description: "18V, two batteries",
};

/** Signs in each subject (creating their profile) and returns their clients. */
export async function people(s: Setup, ...subjects: string[]) {
  const clients = subjects.map((sub) => s.as(sub));
  for (const c of clients) await c.mutation((await import("../convex/_generated/api")).api.users.store, {});
  return clients;
}
