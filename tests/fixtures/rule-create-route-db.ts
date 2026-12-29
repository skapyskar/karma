type RuleCreateRoutePrisma = {
  assistantRule: {
    count(args: unknown): Promise<number>;
    findMany(args: unknown): Promise<Array<{ name: string }>>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  assistantActionLog: {
    findUnique(args: unknown): Promise<{ toolName: string; operationFingerprint: string | null; resultJson: unknown } | null>;
    create(args: unknown): Promise<{ id: string }>;
  };
};

export const prisma = (globalThis as typeof globalThis & { ruleCreateRoutePrisma: RuleCreateRoutePrisma }).ruleCreateRoutePrisma;
