import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { Prisma } from "../../../../../prisma/generated/client";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { ASSISTANT_CAPABILITIES } from "@/lib/assistant/tools";
import { updateRoutineEnabledState } from "@/lib/assistant/capabilityControls";
import { assistantOperationFingerprint } from "@/lib/assistant/operationReceipt";
import { isRoutineCommandCollision, routineCapabilities, routinePreview, validateAssistantRoutine } from "@/lib/assistant/routinePolicy";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

async function readBody(req: Request): Promise<{ body: Record<string, unknown> } | { error: NextResponse }> {
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 16_384) return { error: json({ error: "Routine request is too large." }, 413) };
  const reader = req.body?.getReader();
  if (!reader) return { error: json({ error: "Enter a valid routine request." }, 400) };
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16_384) {
        await reader.cancel();
        return { error: json({ error: "Routine request is too large." }, 413) };
      }
      chunks.push(value);
    }
  } catch {
    return { error: json({ error: "Could not read this routine request." }, 400) };
  }
  const combined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  const raw = new TextDecoder().decode(combined);
  try {
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("shape");
    return { body: body as Record<string, unknown> };
  } catch {
    return { error: json({ error: "Enter a valid routine request." }, 400) };
  }
}

function rateLimited(userId: string) {
  return !checkRateLimit(`assistant-routines:${userId}`, 30, 60_000).allowed;
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const requestedId = new URL(req.url).searchParams.get("id");
    if (requestedId !== null) {
      if (!requestedId || requestedId.length > 100) return json({ error: "Choose a saved routine." }, 400);
      const routine = await prisma.assistantRoutine.findFirst({ where: { id: requestedId, userId, deletedAt: null },
        select: { id: true, name: true, version: true, stepsJson: true } });
      return json({ routine: routine ? { id: routine.id, name: routine.name, version: routine.version,
        steps: Array.isArray(routine.stepsJson) ? routine.stepsJson : [] } : null });
    }
    const routines = await prisma.assistantRoutine.findMany({
      where: { userId, deletedAt: null }, orderBy: { updatedAt: "desc" }, take: 50,
      select: { id: true, name: true, version: true, enabled: true, stepsJson: true, updatedAt: true,
        versions: { orderBy: { version: "desc" }, take: 20, select: { version: true, name: true, stepsJson: true, createdAt: true } },
        runs: { where: { userId }, orderBy: { createdAt: "desc" }, take: 5,
          select: { id: true, routineVersion: true, requestId: true, status: true, resultsJson: true, createdAt: true, completedAt: true } } },
    });
    return json({ reviewedServerRoutineVersion: 1, availableCapabilities: routineCapabilities(ASSISTANT_CAPABILITIES).map(({ id, version, risk, policy, reversible,
      requiredPermissions, tool }) => ({ id, version, risk, policy, reversible, requiredPermissions,
      name: tool.name, description: tool.description, inputSchema: tool.parameters })),
    routines: routines.map(routine => ({ ...routine,
      steps: Array.isArray(routine.stepsJson) ? routine.stepsJson : [],
      preview: routinePreview(Array.isArray(routine.stepsJson) ? routine.stepsJson as never[] : [], routineCapabilities(ASSISTANT_CAPABILITIES)),
    })) });
  } catch {
    return json({ error: "Saved routines are temporarily unavailable." }, 503);
  }
}

export async function POST(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (rateLimited(userId)) return json({ error: "Too many routine changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  if (parsed.body.confirmed !== true) return json({ error: "Review the routine preview and confirm before saving it." }, 409);
  let candidate = parsed.body;
  if (typeof parsed.body.duplicateOfId === "string") {
    const source = await prisma.assistantRoutine.findFirst({ where: { id: parsed.body.duplicateOfId, userId, deletedAt: null },
      select: { stepsJson: true } });
    if (!source) return json({ error: "The routine to duplicate no longer exists." }, 404);
    candidate = { name: parsed.body.name, steps: source.stepsJson };
  }
  const validated = validateAssistantRoutine(candidate, routineCapabilities(ASSISTANT_CAPABILITIES));
  if (!validated.valid) return json({ error: validated.error }, 400);
  if (isRoutineCommandCollision(validated.definition.name)) {
    return json({ error: "That name conflicts with a built-in Skar command. Choose a more specific routine name." }, 409);
  }
  const operationId = parsed.body.operationId === undefined ? null : parsed.body.operationId;
  const requestId = parsed.body.requestId === undefined ? operationId : parsed.body.requestId;
  if (operationId !== null && (typeof operationId !== "string" || !/^[0-9a-f-]{36}$/i.test(operationId) ||
      typeof requestId !== "string" || requestId.length < 8 || requestId.length > 120)) {
    return json({ error: "This routine confirmation has an invalid request identity." }, 400);
  }
  const actionName = "confirm_routine_create";
  const actionArgs = { definition: validated.definition };
  const fingerprint = operationId ? assistantOperationFingerprint(actionName, actionArgs) : null;
  try {
    const saved = await withActiveDeviceWrite(userId, async tx => {
      if (operationId) {
        const existing = await tx.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId } } });
        if (existing) {
          if (existing.toolName !== actionName || existing.operationFingerprint !== fingerprint) throw new Error("ROUTINE_CREATE_OPERATION_REUSED");
          return { response: existing.resultJson as object, replayed: true };
        }
      }
      const nameMatch = await tx.assistantRoutine.findFirst({ where: { userId, normalizedName: validated.definition.normalizedName, deletedAt: null }, select: { id: true } });
      if (nameMatch) throw new Error("ROUTINE_NAME_ALREADY_EXISTS");
      const created = await tx.assistantRoutine.create({ data: {
        userId, name: validated.definition.name, normalizedName: validated.definition.normalizedName,
        version: 1, enabled: true, stepsJson: validated.definition.steps as unknown as Prisma.InputJsonValue,
      } });
      await tx.assistantRoutineVersion.create({ data: {
        routineId: created.id, version: 1, name: created.name, stepsJson: validated.definition.steps as unknown as Prisma.InputJsonValue,
      } });
      const routine = { ...created, steps: validated.definition.steps,
        preview: routinePreview(validated.definition.steps, routineCapabilities(ASSISTANT_CAPABILITIES)) };
      if (operationId && fingerprint && typeof requestId === "string") {
        await tx.assistantActionLog.create({ data: { userId, requestId, operationId, operationFingerprint: fingerprint,
          toolName: actionName, argsJson: JSON.parse(JSON.stringify(actionArgs)),
          resultJson: JSON.parse(JSON.stringify({ routine })) as Prisma.InputJsonValue, undoJson: Prisma.DbNull } });
      }
      return { response: { routine }, replayed: false };
    });
    return json(saved.response, saved.replayed ? 200 : 201);
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (error instanceof Error && error.message === "ROUTINE_NAME_ALREADY_EXISTS") {
      return json({ error: "A routine with that name already exists. Rename it or duplicate it with a distinct name." }, 409);
    }
    if (error instanceof Error && error.message === "ROUTINE_CREATE_OPERATION_REUSED") {
      return json({ error: "This save identity was already used for a different routine. Request a fresh draft." }, 409);
    }
    if (operationId && typeof fingerprint === "string" && error && typeof error === "object" && "code" in error && error.code === "P2002") {
      try {
        const existing = await prisma.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId } } });
        if (existing?.toolName === actionName && existing.operationFingerprint === fingerprint) return json(existing.resultJson as object, 200);
      } catch { /* Unknown outcomes can be checked again with the same operation ID. */ }
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return json({ error: "A routine with that name already exists. Rename it or duplicate it with a distinct name." }, 409);
    }
    return json({ error: "Could not save this routine." }, 503);
  }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (rateLimited(userId)) return json({ error: "Too many routine changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  const { id, expectedVersion } = parsed.body;
  if (typeof id !== "string" || id.length > 100 || !Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 1) {
    return json({ error: "Choose a routine and its current version." }, 400);
  }
  try {
    const current = await prisma.assistantRoutine.findFirst({ where: { id, userId, deletedAt: null } });
    if (!current) return json({ error: "That routine no longer exists." }, 404);
    if (current.version !== expectedVersion) return json({ error: "This routine changed elsewhere. Refresh it before editing." }, 409);
    const updateDefinition = Object.hasOwn(parsed.body, "name") || Object.hasOwn(parsed.body, "steps");
    if (updateDefinition && parsed.body.confirmed !== true) return json({ error: "Review the new routine version and confirm before saving it." }, 409);
    let name = current.name;
    let normalizedName = current.normalizedName;
    let steps = current.stepsJson;
    let nextVersion = current.version;
    if (updateDefinition) {
      const validated = validateAssistantRoutine({ name: parsed.body.name ?? current.name, steps: parsed.body.steps ?? current.stepsJson }, routineCapabilities(ASSISTANT_CAPABILITIES));
      if (!validated.valid) return json({ error: validated.error }, 400);
      if (isRoutineCommandCollision(validated.definition.name)) return json({ error: "That name conflicts with a built-in Skar command." }, 409);
      name = validated.definition.name;
      normalizedName = validated.definition.normalizedName;
      steps = validated.definition.steps as unknown as Prisma.JsonValue;
      nextVersion++;
    }
    if (parsed.body.enabled !== undefined && typeof parsed.body.enabled !== "boolean") return json({ error: "Routine enabled state must be true or false." }, 400);
    const routine = await withActiveDeviceWrite(userId, async tx => {
      const changed = !updateDefinition && typeof parsed.body.enabled === "boolean"
        ? await updateRoutineEnabledState(tx, userId, current, parsed.body.enabled)
        : await tx.assistantRoutine.updateMany({ where: { id, userId, version: current.version, deletedAt: null }, data: {
        name, normalizedName, stepsJson: steps as Prisma.InputJsonValue, version: nextVersion,
        ...(typeof parsed.body.enabled === "boolean" ? { enabled: parsed.body.enabled } : {}),
      } });
      if (!changed.count) throw new Error("ROUTINE_VERSION_CONFLICT");
      if (updateDefinition) await tx.assistantRoutineVersion.create({ data: {
        routineId: id, version: nextVersion, name, stepsJson: steps as Prisma.InputJsonValue,
      } });
      return tx.assistantRoutine.findFirstOrThrow({ where: { id, userId, deletedAt: null } });
    });
    return json({ routine: { ...routine, steps: Array.isArray(steps) ? steps : [],
      preview: routinePreview(Array.isArray(steps) ? steps as never[] : [], routineCapabilities(ASSISTANT_CAPABILITIES)) } });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (error instanceof Error && error.message === "ROUTINE_VERSION_CONFLICT") return json({ error: "This routine changed elsewhere. Refresh it before editing." }, 409);
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") return json({ error: "A routine with that name already exists." }, 409);
    return json({ error: "Could not update this routine." }, 503);
  }
}

export async function DELETE(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (rateLimited(userId)) return json({ error: "Too many routine changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  if (parsed.body.confirmed !== true) return json({ error: "Confirm removal of this routine. Its saved run history will remain." }, 409);
  if (typeof parsed.body.id !== "string" || !Number.isSafeInteger(parsed.body.expectedVersion)) return json({ error: "Choose the routine and its current version." }, 400);
  try {
    const deleted = await withActiveDeviceWrite(userId, tx => tx.assistantRoutine.updateMany({ where: {
      id: parsed.body.id as string, userId, version: Number(parsed.body.expectedVersion), deletedAt: null,
    }, data: { deletedAt: new Date(), enabled: false } }));
    return deleted.count ? json({ deleted: true }) : json({ error: "That routine changed or no longer exists." }, 409);
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not remove this routine." }, 503);
  }
}
