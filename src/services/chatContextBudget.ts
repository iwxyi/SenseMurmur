// Soft input allowance. Provider output caps are independent of the input
// window. Never cut a user request or a mandatory room contract to meet it.
export const CHAT_INPUT_UNITS = 10000;
export const IMAGE_UNITS = 1024;
export const OPTIONAL_CUE_UNITS = 800;

export function textUnits(text: string) {
  let quarters = 0;
  for (let i = 0; i < text.length; i++) quarters += text.charCodeAt(i) < 128 ? 1 : 4;
  return Math.ceil(quarters / 4);
}

export function messageUnits(message: { content: string; attachments?: unknown[] }) {
  return 4 + textUnits(message.content) + (message.attachments?.length || 0) * IMAGE_UNITS;
}

export function recallAllowance(system: string, transcriptUnits: number) {
  return Math.max(0, CHAT_INPUT_UNITS - textUnits(system) - transcriptUnits);
}

// Treat an excerpt as indivisible. Keep room for source attribution, the
// summary and the answer protocol, and recompute against accumulated evidence.
export function excerptAllowance(remaining: number, followUp: boolean) {
  return Math.max(900, Math.min(followUp ? 1800 : 5600, Math.floor((remaining - 450) * 0.7)));
}

export function fitSearchResults(lines: string[], remaining: number) {
  const selected: string[] = [];
  let left = Math.min(2400, Math.max(400, remaining - 180));
  for (const line of lines) {
    const cost = textUnits(line) + 2;
    if (cost > left) continue;
    selected.push(line);
    left -= cost;
  }
  return selected;
}

// Background extraction has a separate allowance. New evidence is never clipped.
export const FACT_CONTEXT_UNITS = 1600;
export const FACT_MERGE_UNITS = 1200;
export const FACT_MERGE_LIMIT = 12;
