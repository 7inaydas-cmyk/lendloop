import { clerkMiddleware } from "@clerk/nextjs/server";

// Clerk reads the session here. Authorisation is not done in this layer: every
// rule lives in the Convex functions.
export default clerkMiddleware();

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
