export async function requireUser() {
  return { user: (globalThis as typeof globalThis & { reminderCancelTestUser: { id: string } }).reminderCancelTestUser };
}
