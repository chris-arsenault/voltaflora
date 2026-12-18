// Positions are taken from each active voice, including release tails.
export function playheads(part: any, heads: Record<string, number[]> = {}) {
  if (!part) return heads;
  for (const voice of part.stacks)
    for (const root of voice.sampleStates)
      for (const state of [root, ...(root.copies || [])]) {
        if (!state?.playing) continue;
        const x = state.cursor / state.buffer.left.length;
        const list = (heads[state.moduleId] ??= []);
        if (!list.includes(x)) list.push(x);
      }
  return heads;
}
