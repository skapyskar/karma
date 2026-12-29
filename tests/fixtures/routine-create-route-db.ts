type RoutineCreateRoutePrisma = {
  assistantRoutine: {
    findFirst(args: unknown): Promise<{ id: string } | null>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  assistantRoutineVersion: { create(args: unknown): Promise<unknown> };
  assistantActionLog: {
    findUnique(args: unknown): Promise<{ toolName: string; operationFingerprint: string | null; resultJson: unknown } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
};

export const prisma = (globalThis as typeof globalThis & { routineCreateRoutePrisma: RoutineCreateRoutePrisma }).routineCreateRoutePrisma;
