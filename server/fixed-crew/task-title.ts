// The Planner words the lead-in several ways: "Owner request:", "Owner's request, verbatim:", "Owner requests, verbatim:", "The owner's words exactly:".
const OWNER_LEAD_IN = /^\s*(?:the\s+)?owner(?:['’]s)?\s+(?:original\s+)?(?:requests?|words|asks?)\s*,?\s*(?:(?:verbatim|exactly|as\s+written)\s*)?:\s*/iu;
const REVISION_LEAD_IN = /^\s*(?:Proposed\s+)?plan\s+revision\s+\d+\s+(?:preserves?|keeps?|retains?)\s+(?:the\s+)?(?:original\s+)?(?:owner(?:'s)?\s+)?(?:request|words)(?:\s+verbatim)?\s*:\s*/iu;
const stripLeadIn = (scope: string): string => scope.replace(REVISION_LEAD_IN, "").replace(OWNER_LEAD_IN, "").trim();

// The quoted request ends at the first closing quote that is followed by the end, by its own full stop and a new sentence, or by a new sentence;
// a quote inside the text (before a lowercase word) stays part of the title. -1 when the text does not start with a quote or never closes it.
function quotedEnd(text: string): number {
  const closing = ({ '"': '"', "'": "'", "“": "”", "‘": "’" } as Record<string, string>)[text[0]];
  for (let i = closing ? 1 : text.length; i < text.length; i += 1) {
    if (text[i] === closing && /^(?:\s*$|[,;:]|[.!?]+(?:\s*$|\s+[\p{Lu}\p{N}])|\s+[\p{Lu}\p{N}])/u.test(text.slice(i + 1))) return i;
  }
  return -1;
}

// What the owner typed, taken from a Planner scope that starts "Owner request...: "<words>"". null when the scope has no such lead-in and quote.
export function ownerRequestOf(scope: string): string | null {
  const text = stripLeadIn(scope);
  if (text === scope.trim()) return null;
  const end = quotedEnd(text);
  const request = end > 0 ? text.slice(1, end).replace(/\s+/gu, " ").trim() : "";
  return request || null;
}

// Plan scope is historical evidence. Only derived display titles and Git subjects are shortened.
export function taskTitle(scope: string, maximum = 80): string {
  let text = stripLeadIn(scope);
  const end = quotedEnd(text);
  if (end > 0) text = text.slice(1, end);
  text = text
    .replace(/^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/gu, "").trim()
    .replace(/\s+/gu, " ").replace(/\u2014/gu, "-");
  const sentence = /[。！？]|[.!?](?=["'\u201c\u201d\u2018\u2019]*(?:\s|$))/u.exec(text);
  if (sentence) text = text.slice(0, sentence.index + 1);
  // A closing quote and full stop left over from a quoted request whose opening quote was removed ("...to My Demo".) are dropped as a pair.
  const stray = /(["”’])[.!?]$/u.exec(text);
  if (stray && [...text.matchAll(/["“”]/gu)].length % 2 === 1 && stray[1] !== "’") text = text.slice(0, stray.index).trimEnd();
  if ([...text].length > maximum) {
    const prefix = [...text].slice(0, maximum - 1).join("");
    const boundary = prefix.lastIndexOf(" ");
    text = (boundary > 0 ? prefix.slice(0, boundary) : prefix).trimEnd() + "…";
  }
  return text || "Pack work";
}
