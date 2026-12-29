type ReminderCancelRoutePrisma = {
  reminder: {
    findFirst: (...args: unknown[]) => Promise<unknown>;
    update: (...args: unknown[]) => Promise<unknown>;
  };
  reminderDelivery: { updateMany: (...args: unknown[]) => Promise<unknown> };
};

export const prisma = (globalThis as typeof globalThis & { reminderCancelRoutePrisma: ReminderCancelRoutePrisma }).reminderCancelRoutePrisma;
