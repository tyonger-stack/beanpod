export function appendInlineMarkdown(node, text) {
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    node.append(document.createTextNode(text.slice(offset, match.index)));
    const token = match[0];
    const strong = token.startsWith('**');
    const content = document.createElement(strong ? 'strong' : token.startsWith('`') ? 'code' : 'em');
    content.textContent = token.slice(strong ? 2 : 1, strong ? -2 : -1);
    node.append(content);
    offset = match.index + token.length;
  }
  node.append(document.createTextNode(text.slice(offset)));
}

export function formatRecordingMarkdown(text) {
  const fragment = document.createDocumentFragment();
  let list;
  let code;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('```')) {
      if (code) code = undefined;
      else {
        const block = document.createElement('pre');
        code = document.createElement('code');
        block.append(code);
        fragment.append(block);
      }
      list = undefined;
    } else if (code) {
      code.append(document.createTextNode(line + '\n'));
    } else {
      const bullet = line.match(/^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/);
      if (bullet) {
        const tag = bullet[1] ? 'UL' : 'OL';
        if (list?.tagName !== tag) {
          list = document.createElement(tag);
          fragment.append(list);
        }
        const item = document.createElement('li');
        appendInlineMarkdown(item, bullet[3]);
        list.append(item);
      } else {
        list = undefined;
        if (!line.trim()) continue;
        const heading = line.match(/^(#{1,6})\s+(.+)$/);
        const quote = line.match(/^>\s?(.*)$/);
        const block = document.createElement(heading ? `h${Math.min(6, heading[1].length + 2)}` : quote ? 'blockquote' : 'p');
        appendInlineMarkdown(block, heading?.[2] ?? quote?.[1] ?? line);
        fragment.append(block);
      }
    }
  }
  return fragment;
}
