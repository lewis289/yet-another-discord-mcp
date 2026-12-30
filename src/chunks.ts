/** Keep complete messages intact. Balance common Markdown fences across splits. */
export function chunks(content: string, machine?: string) {
  const tag = machine ? `*[${machine}]* ` : "";
  const result: string[] = [];
  let reopen = "";
  while (content.length) {
    const prefix = tag + reopen;
    const room = 2000 - prefix.length;
    if (content.length <= room) {
      result.push(prefix + content);
      break;
    }
    // Leave space for a synthetic closing fence.
    let end = room - 4;
    // Avoid creating an extra part for an early newline in a two-part post.
    const minimum =
      content.length <= end + room
        ? Math.max(end / 2, content.length - room)
        : end / 2;
    const window = content.slice(0, end);
    for (const delimiter of ["\n", " "]) {
      const boundary = window.lastIndexOf(delimiter) + 1;
      if (boundary >= minimum) {
        end = boundary;
        break;
      }
    }
    if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
    while (content[end] === "`" && content[end - 1] === "`" && end > room - 8)
      end--;
    const part = content.slice(0, end);
    for (const match of part.matchAll(/^\s{0,3}```([^\n`]{0,64})(?=\n|$)/gm)) {
      reopen = reopen ? "" : "```" + match[1] + "\n";
    }
    result.push(prefix + part + (reopen ? "\n```" : ""));
    content = content.slice(end);
  }
  return result;
}
