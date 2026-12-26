/** Pure shared review syntax: neither provider nor client can invent graph edges
 * or expand consent. Terminal clauses remain literal, not model interpretations. */
export function splitTaskGraphReview(text:string) {
  const raw=text.trim();
  if(raw.length>700 || raw.normalize("NFKC")!==raw || /[\r\n?;\u0000-\u001f\u007f\u2028\u2029]/.test(raw) || !/^review (?:(?:automatic|background) )?task graph /i.test(raw)) return null;
  const automatic=/^review automatic task graph /i.test(raw);
  const background=/^review background task graph /i.test(raw);
  let body=raw.replace(/^review (?:(?:automatic|background) )?task graph /i,"");
  const pause=/ then pause music$/i.test(body);
  if(pause) body=body.replace(/ then pause music$/i,"");
  const focus=body.match(/ then start focus for ([1-9]\d{0,2}) minutes$/i);
  const minutes=focus?Number(focus[1]):undefined;
  if(focus) body=body.slice(0,-focus[0].length);
  if(minutes!==undefined && minutes>180) return null;
  const end=body.match(/ then list (reminders|routines)$/i);
  const domain=end?.[1].toLowerCase() as "reminders"|"routines"|undefined;
  if(end && (pause || focus)) return null;
  if(end) body=body.slice(0,-end[0].length);
  const ordered=/\s+then\s+/i.test(body);
  if(ordered && /\s+and\s+/i.test(body)) return null;
  const parts=body.split(ordered?/\s+then\s+/i:/\s+and\s+/i);
  if(parts.length<1 || parts.length>4) return null;
  if(background && (ordered || minutes===undefined || pause || domain)) return null;
  return {parts,ordered,domain,minutes,pause,automatic,background};
}
