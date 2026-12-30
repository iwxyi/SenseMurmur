// STT returns an evolving transcript. TTS supplies duration but no per-sentence timestamps.
export function captionLines(text: string) {
  const lines: string[] = [];
  const sentences = text.trim().match(/[^。！？!?\n]+?(?:[。！？!?]+[”’」』"]*|\.+(?=\s|$)|\n+|$)/gu) ?? [];
  for (const sentence of sentences) {
    const rest = Array.from(sentence.trim());
    while (rest.length > 30) {
      const split = rest.slice(0, 28).findLastIndex(char => /[，、,；;：:\s]/u.test(char));
      lines.push(rest.splice(0, split >= 10 ? split + 1 : 28).join('').trim());
    }
    if (rest.length) lines.push(rest.join('').trim());
  }
  return lines.filter(Boolean);
}

export function captionTimeline(text: string, durationMs: number) {
  const lines = captionLines(text);
  const weights = lines.map(line => Array.from(line).length + 2);
  const total = weights.reduce((sum, n) => sum + n, 0);
  let elapsed = 0;
  return lines.map((line, i) => {
    elapsed += weights[i];
    return { line, end: durationMs * elapsed / total };
  });
}
