export type VoiceSessionState = "idle" | "listening" | "processing" | "speaking" | "follow-up" | "cancelled" | "error";

/** Owns a single UI voice turn and rejects duplicate or late recognizer callbacks. */
export class VoiceSessionController {
  private sequence = 0;
  private accepted = false;
  state: VoiceSessionState = "idle";
  activeId: number | null = null;
  readonly minimumTranscriptConfidence = 0.45;
  readonly minimumApprovalConfidence = 0.75;

  startListening(): number | null {
    if (!["idle", "follow-up", "cancelled", "error"].includes(this.state)) return null;
    this.activeId = ++this.sequence;
    this.accepted = false;
    this.state = "listening";
    return this.activeId;
  }

  acceptTranscript(id: number, transcript: string): boolean {
    if (id !== this.activeId || this.state !== "listening" || this.accepted || !transcript.trim()) return false;
    this.accepted = true;
    this.state = "processing";
    return true;
  }

  /** A finalized transcript has been admitted exactly once for the active voice turn.
   * Local playback controls need this lifecycle guard, not a mutation confidence gate. */
  hasAcceptedTranscript(): boolean {
    return this.activeId !== null && this.state === "processing" && this.accepted;
  }

  isConfidentForTranscript(confidence?: number): boolean {
    return confidence === undefined || (Number.isFinite(confidence) && confidence >= this.minimumTranscriptConfidence);
  }

  isConfidentForApproval(confidence?: number): boolean {
    return confidence !== undefined && Number.isFinite(confidence) && confidence >= this.minimumApprovalConfidence && confidence <= 1;
  }

  transition(next: VoiceSessionState, id = this.activeId): boolean {
    if (id !== this.activeId || this.activeId === null) return false;
    const allowed: Record<VoiceSessionState, VoiceSessionState[]> = {
      idle: ["listening"], listening: ["processing", "idle", "error", "cancelled"],
      processing: ["speaking", "follow-up", "idle", "error", "cancelled"],
      speaking: ["follow-up", "idle", "error", "cancelled"],
      "follow-up": ["listening", "idle", "error", "cancelled"],
      cancelled: ["idle", "listening"], error: ["idle", "listening"],
    };
    if (!allowed[this.state].includes(next)) return false;
    this.state = next;
    if (next === "idle" || next === "cancelled" || next === "error") this.activeId = null;
    return true;
  }

  interrupt(): boolean {
    if (this.activeId === null || !["speaking", "listening", "follow-up"].includes(this.state)) return false;
    this.activeId = null;
    this.sequence++;
    this.accepted = false;
    this.state = "idle";
    return true;
  }

  cancel(): boolean {
    if (this.activeId === null) return false;
    this.activeId = null;
    this.sequence++;
    this.accepted = false;
    this.state = "cancelled";
    return true;
  }
}
