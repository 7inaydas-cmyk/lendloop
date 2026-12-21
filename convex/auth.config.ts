import type { AuthConfig } from "convex/server";

// The issuer is your Clerk Frontend API URL, for example
// https://your-app.clerk.accounts.dev. It is read from the Convex deployment's
// environment (set it with `npx convex env set CLERK_JWT_ISSUER_DOMAIN <url>`).
// `applicationID` must match the `aud` claim: "convex" is what both Clerk's
// Convex integration and a JWT template named "convex" produce.
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
