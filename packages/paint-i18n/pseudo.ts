const accents: Record<string, string> = {
  a: "á",
  e: "ë",
  i: "ï",
  o: "ô",
  u: "ü",
  A: "Á",
  E: "Ë",
  I: "Ï",
  O: "Ô",
  U: "Ü",
};
export function pseudoText(text: string): string {
  const parts = text.split(/(\{\{.*?\}\}|\$t\(.*?\)|<[^>]*>)/g);
  return `［${parts
    .map((part, index) => {
      if (index % 2) return part;
      // Distribute expansion over words: a paragraph must not gain a single
      // unbreakable 60-character padding suffix that no natural language has.
      const words = part.match(/\S+/g) || [];
      const weight = words.reduce((sum, word) => sum + word.length, 0);
      const padding = Math.ceil(part.length * 0.4);
      let cumulative = 0;
      let emitted = 0;
      return part.replace(/\S+/g, (word) => {
        cumulative += word.length;
        const target = Math.round((padding * cumulative) / weight);
        const extra = target - emitted;
        emitted = target;
        return word.replace(/[aeiouAEIOU]/g, (c) => accents[c]) + "~".repeat(extra);
      });
    })
    .join("")}］`;
}
export function pseudoResource(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === "string" ? pseudoText(item) : pseudoResource(item as Record<string, unknown>),
    ]),
  );
}
