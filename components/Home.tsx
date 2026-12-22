"use client";

import { useCallback, useEffect, useState } from "react";
import { SignInButton, SignOutButton, useAuth, UserButton } from "@clerk/nextjs";
import { Authenticated, AuthLoading, Unauthenticated, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { errorMessage } from "@/lib/format";
import { useDayKey } from "@/lib/useToday";
import { AppShell } from "./AppShell";
import { Button, ErrorNote } from "./ui";

export function Home() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight">LendLoop</h1>
        <Authenticated>
          <UserButton />
        </Authenticated>
      </header>
      <AuthLoading>
        <p className="text-sm text-stone-500">Loading...</p>
      </AuthLoading>
      <Unauthenticated>
        <PublicPage />
      </Unauthenticated>
      <Authenticated>
        <SignedInApp />
      </Authenticated>
    </div>
  );
}

/** Signed in to Clerk, but Convex has not accepted it after a few seconds. */
function useRejectedSignIn() {
  const { isSignedIn } = useAuth();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!isSignedIn) return;
    const timer = setTimeout(() => setWaited(true), 5000);
    return () => { clearTimeout(timer); setWaited(false); };
  }, [isSignedIn]);
  return !!isSignedIn && waited;
}

function PublicPage() {
  const tools = useQuery(api.tools.listPublic, { day: useDayKey() });
  const rejected = useRejectedSignIn();
  return (
    <main>
      <section className="mb-10">
        <h2 className="text-4xl font-semibold tracking-tight">Borrow what you need. Lend what you don&apos;t.</h2>
        <p className="mt-3 max-w-xl text-stone-600">
          LendLoop is a tool-lending board for neighbours. List a drill you rarely use, or ask to borrow one for the weekend.
        </p>
        <div className="mt-6">
          {rejected ? (
            <>
              <ErrorNote message="You are signed in, but LendLoop's server did not accept it. If you are setting the app up, check the Clerk and Convex connection in the README." />
              <SignOutButton><Button className="mt-3" tone="light">Sign out</Button></SignOutButton>
            </>
          ) : (
            <SignInButton mode="modal" withSignUp>
              <Button>Sign in to lend or borrow</Button>
            </SignInButton>
          )}
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-sm font-medium uppercase tracking-wide text-stone-500">Available tools</h3>
        {tools === undefined ? (
          <p className="text-sm text-stone-500">Loading...</p>
        ) : tools.length === 0 ? (
          <p className="text-sm text-stone-500">No tools are available right now.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {tools.map((tool, i) => (
              <li key={i} className="flex items-center justify-between rounded-lg border border-stone-200 bg-white px-4 py-3">
                <span className="font-medium">{tool.name}</span>
                <span className="text-sm capitalize text-stone-500">{tool.category}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function SignedInApp() {
  const store = useMutation(api.users.store);
  const me = useQuery(api.users.me);

  const [error, setError] = useState<string | null>(null);

  // Creates the profile (role "user") on first sign-in and keeps name and email fresh.
  const saveProfile = useCallback(() => {
    store().then(
      () => setError(null),
      (e) => setError(errorMessage(e)),
    );
  }, [store]);
  useEffect(saveProfile, [saveProfile]);

  if (me) return <AppShell me={me} />;
  if (!error) return <p className="text-sm text-stone-500">Setting up your profile...</p>;
  return (
    <div>
      <ErrorNote message={`We could not set up your profile. ${error}`} />
      <Button className="mt-3" onClick={() => { setError(null); saveProfile(); }}>Try again</Button>
    </div>
  );
}
