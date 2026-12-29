/** Explicit single-setting requests; no questions, compound or conditional changes. */
export function requestedReplyAutoplay(message: string): boolean | null {
  const text = message.normalize("NFKC").trim().replace(/[.!]+$/g, "").replace(/\s+/g, " ");
  const target = "(?:assistant (?:reply|replies) (?:auto[- ]?play|automatic playback)|(?:auto[- ]?play|automatic playback) (?:for |of )?assistant replies|auto[- ]?play(?: assistant replies)?)";
  const match = new RegExp(`^(?:please )?(enable|disable|turn on|turn off) ${target}(?: please)?$`, "i").exec(text);
  if (match) return /^(?:enable|turn on)$/i.test(match[1]);
  if (/^(?:please )?play (?:my |the )?assistant replies automatically$/i.test(text)) return true;
  if (/^(?:please )?(?:stop playing|do not play|don't play) (?:my |the )?assistant replies automatically$/i.test(text)) return false;
  const hinglish = /^(?:assistant replies )?auto[- ]?play (on|off) (?:kar do|karo)$/i.exec(text);
  if (hinglish) return hinglish[1].toLowerCase() === "on";
  const hindi = /^(?:असिस्टेंट जवाबों का )?ऑटोप्ले (चालू|बंद) करो$/u.exec(text);
  return hindi ? hindi[1] === "चालू" : null;
}
