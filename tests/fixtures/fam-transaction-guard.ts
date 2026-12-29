export async function withFamMembershipTransaction() {
  throw new Error("Unexpected membership transaction before account rejection");
}
