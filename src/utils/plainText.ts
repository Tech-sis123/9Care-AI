/**
 * Turns Markdown into clean plain text for chat windows that show text as-is.
 *
 * The doctor and patient chat bubbles display raw text, so a model reply like
 * "## Assessment" or "**BP 160/110**" shows its # and * symbols. The prompts ask for
 * plain text; this is the safety net for when a model slips. It keeps the structure
 * (section titles, bullets, numbered steps, citations) and removes only the markup.
 */
export function toPlainText(input: string): string {
  if (!input) return '';
  let text = input.replace(/\r\n?/g, '\n');

  // Code fences: keep what is inside, drop the ``` lines
  text = text.replace(/^[ \t]*```[^\n]*$/gm, '');

  // Tables: drop the |---|---| divider rows, turn other rows into "cell; cell"
  text = text.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$\n?/gm, '');
  text = text.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_m, row: string) =>
    row
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean)
      .join('; ')
  );

  // Horizontal rules (---, ***, ___)
  text = text.replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, '');

  // Headings: "## Management plan" becomes a title line "Management plan:"
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_m, title: string) =>
    /[:?!.]$/.test(title) ? title : `${title}:`
  );

  // Block quotes
  text = text.replace(/^[ \t]{0,3}>[ \t]?/gm, '');

  // Bullets written with * or + become "- "
  text = text.replace(/^([ \t]*)[*+][ \t]+/gm, '$1- ');

  // Bold and italics, keeping the words
  text = text.replace(/\*\*\*(.+?)\*\*\*/g, '$1');
  text = text.replace(/\*\*(.+?)\*\*/g, '$1');
  text = text.replace(/__(.+?)__/g, '$1');
  text = text.replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?=[^\w*]|$)/gm, '$1$2');
  text = text.replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?=[^\w_]|$)/gm, '$1$2');

  // Inline code
  text = text.replace(/`([^`\n]+)`/g, '$1');

  // Links: [text](url) becomes "text (url)"; images keep their alt text
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)');

  // Any * or # left over as stray markup at the start of a line
  // (patterns use [ \t] rather than \s so they never swallow the blank lines between sections)
  text = text.replace(/^([ \t]*)[#*]+[ \t]+/gm, '$1');

  // Tidy spacing
  text = text.replace(/[ \t]+$/gm, '');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}
