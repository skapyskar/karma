import { createJiti as load } from "jiti";

// Load Prisma through Node. Transpiling the bundled runtime can break
// path.sep inside interactive transactions, including Fam creation.
export function createJiti(filename, options = {}) {
  return load(filename, {
    ...options,
    nativeModules: ["@prisma/client", "@prisma/adapter-pg", "@prisma/client-runtime-utils", "google-auth-library"],
    rebuildFsCache: true,
  });
}
