// End-to-end check of the n8n setup. GitHub runs it from .github/workflows/docker.yml.
// It expects steps 2, 6 and 7 of the README to be done and the reminder workflow to run
// every few seconds. It adds test people and a test loan, so point it at a throwaway
// Convex deployment.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const N8N_LOG = process.env.N8N_LOG ?? "docker compose logs --no-color n8n";
const WEBHOOK = process.env.N8N_WEBHOOK ?? "http://localhost:5678/webhook/lendloop-request-events";

const sh = (command) => execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const quote = (value) => `'${JSON.stringify(value)}'`;

/** Runs a Convex function, signed in as `person` when one is given. */
function convex(name, args = {}, person) {
  const identity = person ? ` --identity ${quote({ issuer: "https://check.example", ...person })}` : "";
  const out = sh(`npx convex run ${name} ${quote(args)}${identity}`).trim();
  return out ? JSON.parse(out) : null;
}

async function until(what, test, seconds = 60) {
  for (let i = 0; i < seconds; i++) {
    const value = await test();
    if (value) return value;
    await sleep(1000);
  }
  throw new Error(`Gave up after ${seconds}s waiting for: ${what}`);
}

const lender = { subject: "user_check_lender", name: "Check Lender", email: "lender@example.com" };
const borrower = { subject: "user_check_borrower", name: "Check Borrower", email: "borrower@example.com" };
const events = () => convex("automation:recentEvents", {}, lender);
const reminders = () => events().filter((e) => e.kind === "reminder");

await until("the webhook to refuse an unsigned message", async () => {
  const response = await fetch(WEBHOOK, { method: "POST", body: "{}" }).catch(() => null);
  return response?.status === 401;
});
console.log("ok  n8n refuses an unsigned message");

convex("users:store", {}, lender);
convex("users:store", {}, borrower);
convex("users:setRole", { clerkId: lender.subject, role: "admin" });
const toolId = convex("tools:create", { name: "Check Drill", category: "power tools", condition: "good", description: "" }, lender);
const today = new Date().toISOString().slice(0, 10);
const loanId = convex("loans:request", { toolId, startDate: today, endDate: today }, borrower);
convex("loans:respond", { loanId, decision: "approve" }, lender);

for (const event of ["request_created", "request_approved"]) {
  await until(`${event} to be recorded as sent`, () => events().some((e) => e.event === event && e.status === "sent"));
  console.log(`ok  Convex sent ${event} and n8n accepted it`);
}
await until("the notification in the n8n log", () => /\[LendLoop notification\].*Check Drill.*approved/.test(sh(N8N_LOG)), 10);
console.log("ok  the notification is in the n8n log");

console.log(`    ${convex("demo:makeNewestLoanOverdue")}`);
await until("the reminder to be written back", () => reminders().length > 0);
assert.match(sh(N8N_LOG), /\[LendLoop reminder\] to=borrower@example\.com :: "Check Drill"/);
console.log("ok  n8n fetched the overdue loan and wrote the reminder back to Convex");

await sleep(12_000); // at least two more scheduled runs
assert.deepEqual(reminders().map((e) => e.status), ["sent"]);
console.log("ok  later runs the same day send nothing more");
