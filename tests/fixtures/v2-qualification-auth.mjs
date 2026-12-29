// Explicit test-only route authentication boundary; no production session,
// OAuth, cookie, or external account is accessed by the qualification runner.
export async function requireUser() {
  if (!globalThis.__karmaQualificationUser) throw Error("No synthetic account bound");
  return { user: globalThis.__karmaQualificationUser };
}
