/** Explicit sync-conflict intent admission shared by provider profiles. */
export function asksToInspectSyncConflicts(message: string) {
  return syncConflictResolutionIntent(message) !== null ||
    /\b(?:sync|synced|syncing|unsynced|upload)\b.{0,70}\b(?:conflicts?|rejected|failed|not synced|didn['’]?t sync|did not sync)\b/i.test(message) ||
    /\b(?:conflicts?|rejected|failed)\b.{0,70}\b(?:sync|synced|syncing|upload)\b/i.test(message) ||
    /(?:सिंक|sync).{0,40}(?:टकराव|कॉन्फ्लिक्ट|समस्या|नहीं हुआ|नहीं हुए)|(?:sync conflict|unsynced changes)/iu.test(message);
}

export function syncConflictResolutionIntent(message: string): "keep_server" | "force_local" | "discard_rejected" | null {
  if (/(?:discard|remove|drop|forget).{0,45}\b(?:the )?rejected\b.{0,30}\b(?:change|edit|update|task)\b|\b(?:rejected|rejection)\b.{0,35}\b(?:discard|remove|drop)\b/i.test(message) ||
      /(?:reject(?:ed)?\s+hua|rejected)\s+(?:mera|meri|mere\s+)?(?:local\s+)?(?:change|edit|badlaav).{0,35}(?:discard|hata|remove|delete)|(?:अस्वीकृत|रिजेक्टेड).{0,35}(?:बदलाव|एडिट|टास्क).{0,30}(?:हटा|डिस्कार्ड|मिटा)/iu.test(message)) return "discard_rejected";
  if (/\b(?:keep|use|accept|take)\b.{0,45}\b(?:the )?(?:server|remote)(?:['’]s)?\b.{0,35}\b(?:version|change|copy)\b/i.test(message) ||
      /\bserver\b.{0,35}\b(?:keep|use|accept)\b/i.test(message) ||
      /\bserver\b.{0,35}\b(?:wala|wali)\s+version\b.{0,25}\b(?:rakho|rakhna|use karo)\b/i.test(message) ||
      /सर्वर.{0,35}(?:रख|मान|स्वीकार)/iu.test(message)) return "keep_server";
  if (/\b(?:reapply|retry|use|keep)\b.{0,45}\b(?:my|local)\b.{0,25}\b(?:change|version|edit)\b/i.test(message) ||
      /\b(?:reapply|retry)\b.{0,45}\b(?:local|my)\b/i.test(message) ||
      /\b(?:mera|meri|mere)\b.{0,35}\b(?:local\s+)?(?:change|edit)\b.{0,40}\b(?:reapply|retry|apply again|phir se|dobara)\b/i.test(message) ||
      /(?:मेरा|मेरे|मेरी).{0,35}(?:बदलाव|चेंज).{0,35}(?:फिर|दोबारा|लागू)/iu.test(message)) return "force_local";
  return null;
}
