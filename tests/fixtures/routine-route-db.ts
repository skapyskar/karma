type RoutineRoutePrisma = {
  assistantSettings: Record<string, (...args: unknown[]) => Promise<unknown>>;
  assistantRoutine: {
    findFirst: (...args: unknown[]) => Promise<unknown>;
    findMany: (...args: unknown[]) => Promise<unknown>;
    updateMany: (...args: unknown[]) => Promise<unknown>;
  };
};

export const prisma = (globalThis as typeof globalThis & { routineRoutePrisma: RoutineRoutePrisma }).routineRoutePrisma;
