import { marked } from 'marked';

marked.setOptions({
  gfm: true,
  breaks: true,
});

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const renderer = new marked.Renderer();

// Escape raw inline/block HTML to keep rendered AI markdown XSS-safe
renderer.html = ({ text }: { text: string }) => escapeHtml(text);

renderer.link = ({ href, title, tokens }) => {
  const label = marked.Parser.parseInline(tokens);
  const safeHref = href && /^(https?:|mailto:)/i.test(href) ? escapeHtml(href) : '';
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  if (!safeHref) return `<span>${label}</span>`;
  return `<a href="${safeHref}" data-external-link="${safeHref}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
};

renderer.code = ({ text, lang }) => {
  const safeLang = (lang || '').trim().split(/\s+/)[0] || '';
  const escapedCode = escapeHtml(text);
  const encodedRaw = encodeURIComponent(text);
  const langBadge = safeLang ? `<span class="rt-code-lang">${escapeHtml(safeLang)}</span>` : '<span class="rt-code-lang">code</span>';
  return `<div class="rt-code-block"><div class="rt-code-head">${langBadge}<button type="button" class="rt-code-copy" data-copy-code="${encodedRaw}">复制</button></div><pre><code>${escapedCode}</code></pre></div>`;
};

renderer.table = function (token) {
  let headerHtml = '';
  if (token.header.length > 0) {
    const cells = token.header
      .map((cell, idx) => {
        const align = token.align[idx];
        const alignAttr = align ? ` style="text-align:${align}"` : '';
        return `<th${alignAttr}>${this.parser.parseInline(cell.tokens)}</th>`;
      })
      .join('');
    headerHtml = `<thead><tr>${cells}</tr></thead>`;
  }
  const bodyRows = token.rows
    .map((row) => {
      const cells = row
        .map((cell, idx) => {
          const align = token.align[idx];
          const alignAttr = align ? ` style="text-align:${align}"` : '';
          return `<td${alignAttr}>${this.parser.parseInline(cell.tokens)}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<div class="rt-table-wrap"><table>${headerHtml}<tbody>${bodyRows}</tbody></table></div>`;
};

export function renderMarkdown(source: string): string {
  if (!source) return '';
  try {
    return marked.parse(source, { renderer, async: false }) as string;
  } catch {
    return `<p>${escapeHtml(source)}</p>`;
  }
}
