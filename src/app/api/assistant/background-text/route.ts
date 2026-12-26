import type { NextRequest } from "next/server";
import { handleAssistantChat } from "@/lib/assistant/chatRoute";

export const maxDuration = 60;
export async function POST(req: NextRequest) {
  return handleAssistantChat(req, "background-text");
}
