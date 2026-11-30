export interface Mentionable {
  id: string;
  display_name: string;
}

/** The `@name` being typed just before the cursor. */
export interface MentionQuery {
  start: number;
  text: string;
}

export function mentionQueryAt(body: string, cursor: number): MentionQuery | null {
  // Names can have spaces, so allow a few words. An email address is not a mention.
  const match = /(?:^|[\s(])@([^@\n]{0,40})$/.exec(body.slice(0, cursor));
  if (!match) return null;
  return { start: cursor - match[1].length - 1, text: match[1] };
}

export function matchingPeople<T extends Mentionable>(people: T[], query: string): T[] {
  const needle = query.toLowerCase();
  return people.filter((person) => {
    const name = person.display_name.toLowerCase();
    return name.startsWith(needle) || name.split(/\s+/).some((word) => word.startsWith(needle));
  });
}

export function insertMention(
  body: string,
  cursor: number,
  query: MentionQuery,
  name: string,
): { body: string; cursor: number } {
  const before = `${body.slice(0, query.start)}@${name} `;
  return { body: before + body.slice(cursor).replace(/^ /, ""), cursor: before.length };
}

/** The people who were picked and whose `@name` is still in the text. */
export function mentionedIds(body: string, picked: Mentionable[]): string[] {
  const ids = splitMentions(body, picked)
    .filter((part) => part.mention)
    .map((part) => part.text.slice(1));
  return picked.filter((person) => ids.includes(person.display_name)).map((person) => person.id);
}

/** Splits a comment so mentions can be highlighted. Longer names first, so "Ann Lee" beats "Ann". */
export function splitMentions(
  body: string,
  mentions: Mentionable[],
): { text: string; mention: boolean }[] {
  const names = [...new Set(mentions.map((person) => person.display_name))]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return [{ text: body, mention: false }];
  // The name must end there: "@Ann" is not part of "@Annette".
  const pattern = new RegExp(`(@(?:${names.join("|")}))(?![\\p{L}\\p{N}_])`, "gu");
  return body
    .split(pattern)
    .map((text, index) => ({ text, mention: index % 2 === 1 }))
    .filter((part) => part.text);
}
