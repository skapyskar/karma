// Only imported by the isolated route integration harness.
export async function requireUser() {
  return { user: (globalThis as typeof globalThis & { routineTestUser: { id: string } }).routineTestUser };
}
