/**
 * parse.test.ts — unit tests for the transcript's markdown parser.
 *
 * Covers:
 *  - Bracket @[label](target) form (new canonical form for file mentions)
 *  - Bare @token form (legacy agent output, still supported)
 *  - AT_TOKEN_RE trailing-dot stripping
 *  - /command slash tokens
 *  - Which nodes stay in a text run and which split off into blocks of their own
 *
 * Mentions are read back from the chips in the block's HTML: that markup is what
 * gets painted, hovered and clicked.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import type { HtmlBlock, MathBlock } from './document';
import { blockPlainText } from './plain-text';
import type { MentionProvider } from './mention-provider';
import { parseMarkdownToBlocks } from './parse';
import { documentToHtml } from './to-html';
import { sourcePreview } from '../../lib/source-preview';

// Stub provider that resolves any token it receives as a 'file' mention so
// every matched token becomes a pill without needing a registry of known paths.
const echoProvider: MentionProvider = {
  resolve: (token) => ({ id: token, label: token, kind: 'file' }),
};

const nullProvider: MentionProvider = { resolve: () => null };

function htmlBlocks(blocks: ReturnType<typeof parseMarkdownToBlocks>): HtmlBlock[] {
  return blocks.filter((b): b is HtmlBlock => b.kind === 'html');
}

/** The painted markup of every text run, in one element. `null` = no mention provider at all. */
function rendered(
  text: string,
  mentionProvider: MentionProvider | null = echoProvider
): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = htmlBlocks(parseMarkdownToBlocks('t', text, mentionProvider ?? undefined))
    .map((block) => block.html)
    .join('');
  return root;
}

function chips(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.gg-md-mention'));
}

/** What each chip shows (the provider's short name, else the label). */
function mentionLabels(root: HTMLElement): string[] {
  return chips(root).map((chip) => chip.textContent ?? '');
}

/** Stable ids (target path) of the chips. */
function mentionIds(root: HTMLElement): Array<string | undefined> {
  return chips(root).map((chip) => chip.dataset.mentionId);
}

// ── Bracket @[label](target) form ─────────────────────────────────────────────

describe('bracket @[label](target) mention form', () => {
  const bracketCases = [
    ['@[file.ts](/path/to/file.ts)', ['file.ts'], ['/path/to/file.ts']],
    ['@[a](<path with spaces/a.ts>)', ['a'], ['path with spaces/a.ts']],
    ['@[foo.ts](</Users/me/My Project/foo.ts>)', ['foo.ts'], ['/Users/me/My Project/foo.ts']],
    ['Look at @src/foo.ts and @[bar.ts](/path/bar.ts)', ['src/foo.ts', 'bar.ts'], ['src/foo.ts', '/path/bar.ts']],
  ] as const;
  it.each(bracketCases)('resolves %s into mention chips', (text, labels, ids) => {
    const root = rendered(text);
    expect(mentionLabels(root)).toEqual(labels);
    expect(mentionIds(root)).toEqual(ids);
  });

  it('resolves a bracket mention preceded by prose text', () => {
    const root = rendered('See @[foo.ts](/path/foo.ts) for details');
    expect(mentionLabels(root)).toEqual(['foo.ts']);
    expect(mentionIds(root)).toEqual(['/path/foo.ts']);
    expect(root.textContent).toBe('See foo.ts for details');
  });

  it('still folds bracket form when provider returns null (bracket = explicitly authored)', () => {
    const root = rendered('@[file.ts](/path/to/file.ts)', nullProvider);
    expect(mentionLabels(root)).toEqual(['file.ts']);
    expect(root.querySelector('a')).toBeNull();
  });

  /**
   * 输入框里那枚附件 chip 显示的是 `code-card.png`,而落盘的文件名带一段 uuid。
   * provider 只看得见 target,给出的短名就是那个 uuid 名 —— 消息发出去之后,
   * 传输路径就爬到了用户脸上(#5269)。显式写出的 label 必须赢过它。
   */
  it('显式 label 赢过 provider 由路径推出来的短名', () => {
    const basenameProvider: MentionProvider = {
      resolve: (token) => ({ id: token, label: token, name: token.split('/').pop(), kind: 'file' }),
    };
    const root = rendered('@[code-card.png](/tmp/gugu-dropped-blobs/gugu-drop-uuid-code-card.png)', basenameProvider);
    expect(mentionLabels(root)).toEqual(['code-card.png']);
    expect(mentionIds(root)).toEqual(['/tmp/gugu-dropped-blobs/gugu-drop-uuid-code-card.png']);
  });

  it('label 与 target 逐字相同时仍截成短名(agent 惯写的那种 mention 不受影响)', () => {
    // 阴控:少了这一条,上面那条在「label 永远赢」的实现下也绿,而那会把
    // agent 写的 `@[src/auth/jwt.ts](src/auth/jwt.ts)` 从 `jwt.ts` 撑成整条路径。
    const basenameProvider: MentionProvider = {
      resolve: (token) => ({ id: token, label: token, name: token.split('/').pop(), kind: 'file' }),
    };
    expect(mentionLabels(rendered('@[src/auth/jwt.ts](src/auth/jwt.ts)', basenameProvider))).toEqual(['jwt.ts']);
  });

  it('does not fold when no mention provider is supplied', () => {
    // Without a provider, bracket links appear as linked text (not pills)
    const root = rendered('@[file.ts](/path/to/file.ts)', null);
    expect(chips(root)).toHaveLength(0);
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/path/to/file.ts');
  });
});

// ── Trailing dot stripping ─────────────────────────────────────────────────

describe('bare @token trailing-dot stripping', () => {
  const cases = [
    ['Edit @hello.ts.', ['hello.ts']],
    ['See @src/auth/jwt.ts.', ['src/auth/jwt.ts']],
    ['@src/auth/jwt.ts is new', ['src/auth/jwt.ts']],
    ['@a.ts. and @b.ts.', ['a.ts', 'b.ts']],
  ] as const;
  it.each(cases)('parses %s', (text, labels) => {
    expect(mentionLabels(rendered(text))).toEqual(labels);
  });
});

// ── Internal and leading dots preserved ───────────────────────────────────

describe('bare @token dot preservation', () => {
  const cases = [
    ['@src/auth/jwt.ts', ['src/auth/jwt.ts']],
    ['Ignored @.gitignore file', ['.gitignore']],
    ['@foo.bar.baz', ['foo.bar.baz']],
  ] as const;
  it.each(cases)('preserves dots in %s', (text, labels) => {
    expect(mentionLabels(rendered(text))).toEqual(labels);
  });
});

// ── Other bare token shapes ──────────────────────────────────────────────

describe('bare @token standard shapes', () => {
  const cases = [
    ['Closes @issue-42', ['issue-42']],
    ['Call @handleSubmit()', ['handleSubmit()']],
    ['@foo.ts and @bar-baz and @qux()', ['foo.ts', 'bar-baz', 'qux()']],
  ] as const;
  it.each(cases)('matches %s', (text, labels) => {
    expect(mentionLabels(rendered(text))).toEqual(labels);
  });

  it('returns no mentions when provider returns null for bare tokens', () => {
    const root = rendered('@hello.ts', nullProvider);
    expect(chips(root)).toHaveLength(0);
    expect(root.textContent).toBe('@hello.ts');
  });

  it('carries local-agent title and harness metadata into the rendered chip', () => {
    const provider: MentionProvider = {
      resolve: (token) =>
        token === 'user:agent-1'
          ? {
              id: token,
              label: token,
              name: 'Codex 1',
              kind: 'custom',
              title: 'Fix the delivery route',
              engine: 'codex',
              iconUrl: 'data:image/svg+xml,codex',
            }
          : null,
    };
    const [chip] = chips(rendered('@user:agent-1 (name: Codex 1)', provider));

    expect(chip?.textContent).toBe('Codex 1');
    expect(chip?.dataset).toMatchObject({
      mentionId: 'user:agent-1',
      mentionKind: 'custom',
      mentionTitle: 'Fix the delivery route',
      mentionEngine: 'codex',
    });
    expect(chip?.querySelector<HTMLElement>('.gg-md-mention-icon')?.dataset.iconUrl).toBe('data:image/svg+xml,codex');
  });
});

describe('links retain their parsed inline meaning', () => {
  it.each([
    'someone@example.com',
    '<someone@example.com>',
    '[someone@example.com](mailto:someone@example.com)',
    '[**someone@example.com**](mailto:someone@example.com)',
    '[**someone@example.com**][mail]\n\n[mail]: mailto:someone@example.com',
  ])('keeps %s as an email link without a file mention', text => {
    const root = rendered(text);
    const email = text.includes('+tag') ? 'someone+tag@example.com' : 'someone@example.com';
    expect(chips(root)).toHaveLength(0);
    expect(root.querySelector('a')?.getAttribute('href')).toBe(`mailto:${email}`);
    expect(root.textContent).toContain(email);
  });

  it('keeps actual file mentions beside email and ordinary links', () => {
    const root = rendered('someone@example.com and [@src/linked.ts](https://example.com) then @src/actual.ts');
    expect(mentionIds(root)).toEqual(['src/actual.ts']);
    expect(root.querySelector('a[href="mailto:someone@example.com"]')?.textContent).toBe('someone@example.com');
    expect(root.querySelector('a[href="https://example.com"]')?.textContent).toBe('@src/linked.ts');
  });
});

// ── /commands ────────────────────────────────────────────────────────────────

it('leaves a /command as the words it is', () => {
  const root = rendered('/review the changes, then /compact');
  expect(chips(root)).toHaveLength(0);
  expect(root.textContent).toBe('/review the changes, then /compact');
});

// ── Which nodes share a text run ─────────────────────────────────────────────

describe('text runs', () => {
  it('keeps a thematic break inside the run around it', () => {
    const blocks = parseMarkdownToBlocks('t', 'before\n\n---\n\nafter');
    expect(blocks.map((block) => block.kind)).toEqual(['html']);
    expect(htmlBlocks(blocks)[0]!.html).toBe('<p>before</p>\n<hr>\n<p>after</p>');
    expect(blocks[0]!.id).toBe('t#0');
  });

  it.each([
    ['> Hello world', 1],
    ['> > Nested', 2],
    ['Hello world', 0],
  ] as const)('renders %s with %i blockquote level(s)', (text, depth) => {
    const root = rendered(text);
    expect(root.querySelectorAll('blockquote')).toHaveLength(depth);
    expect(root.textContent?.trim()).toBe(text.replaceAll('> ', ''));
  });

  it('keeps code in the run around it, and gives display math, a diagram and a figure blocks of their own, ids in document order', () => {
    const blocks = parseMarkdownToBlocks('t', 'a\n\n```ts\nx\n```\n\nb\n\n$$\ny\n$$\n\n```mermaid\ngraph TD\n```\n\nc\n\n```svg\n<svg/>\n```');
    expect(blocks.map((block) => `${block.kind}${block.kind === 'html' && block.figure ? `(${block.figure.kind})` : ''}:${block.id}`)).toEqual([
      'html:t#0',
      'math:t#1',
      'html(mermaid):t#2',
      'html:t#3',
      'html(svg):t#4',
    ]);
    const run = document.createElement('div');
    run.innerHTML = htmlBlocks(blocks)[0]!.html;
    expect([...run.children].map((child) => child.className || child.tagName)).toEqual(['P', 'gg-md-code', 'P']);
    expect(run.querySelector('.gg-md-code-head > span')?.textContent).toBe('ts');
    expect(htmlBlocks(blocks)[1]).toMatchObject({ figure: { kind: 'mermaid', source: 'graph TD' } });
    expect(blockPlainText(blocks[4]!)).toBe('<svg/>');
  });

  it('gives a closed html-render fence a page block, and keeps one still streaming as code', () => {
    const closed = parseMarkdownToBlocks('t', 'a\n\n```html-render\n<div>bars</div>\n```');
    expect(htmlBlocks(closed).map((block) => block.figure)).toEqual([undefined, { kind: 'html-render', source: '<div>bars</div>' }]);
    expect(blockPlainText(closed[1]!)).toBe('<div>bars</div>');
    const streaming = htmlBlocks(parseMarkdownToBlocks('t', 'a\n\n```html-render\n<div>ba'));
    expect(streaming.map((block) => block.figure)).toEqual([undefined]);
    const run = document.createElement('div');
    run.innerHTML = streaming[0]!.html;
    expect(run.querySelector('.gg-md-code pre > code.language-html')?.textContent).toBe('<div>ba\n');
  });

  it('reads the height an html-render fence header declares, clamped, and none when it names none', () => {
    const height = (header: string) => {
      const block = htmlBlocks(parseMarkdownToBlocks('t', `\`\`\`html-render${header}\n<div>bars</div>\n\`\`\``))[0]!;
      if (block.figure?.kind !== 'html-render') return 'not a page';
      const box = document.createElement('div');
      box.innerHTML = block.html;
      return box.querySelector<HTMLElement>('[data-gg-figure="html-render"]')!.dataset.declared;
    };
    expect(height(' height=320')).toBe('320');
    expect(height(' height=5')).toBe('80');
    expect(height(' height=99999')).toBe('2000');
    expect(height('')).toBeUndefined();
    expect(height(' height=abc')).toBe('not a page');
  });

  it.each([
    ['', ''],
    ['', 'This is plain English.'],
    ['', '<!-- an empty document -->'],
    [' for a chart', '<div>bars</div>'],
    [' height=320 extra', '<div>bars</div>'],
    [' height=320 height=640', '<div>bars</div>'],
  ])('keeps invalid html-render fences as source code (%s, %s)', (meta, source) => {
    const block = htmlBlocks(parseMarkdownToBlocks('t', `\`\`\`html-render${meta}\n${source}\n\`\`\``))[0]!;
    expect(block.figure).toBeUndefined();
    const run = document.createElement('div');
    run.innerHTML = block.html;
    expect(run.querySelector('.gg-md-code-head > span')?.textContent).toBe('text');
    expect(run.querySelector('.gg-md-code pre > code')?.textContent).toBe(`html-render${meta}\n${source}\n`);
  });

  it('leads a web link with its site icon, GitHub with its mark and a private address with the globe, neither requested', () => {
    const root = rendered('[docs](https://example.org/a) [repo](https://github.com/o/r) [box](http://192.168.1.2/x)');
    const icons = [...root.querySelectorAll<HTMLElement>('a .gg-md-link-icon')];
    expect(icons.map((icon) => icon.querySelector('img')?.getAttribute('src') ?? null)).toEqual(['https://example.org/favicon.ico', null, null]);
    expect(icons[1]!.getAttribute('data-mark')).toBe('github');
    expect(icons[2]!.hasAttribute('data-failed')).toBe(true);
    expect(root.textContent).toBe('docs repo box');
  });

  it('reads like the chat bubble: raw HTML stays text, a typed newline is a line break', () => {
    const root = rendered('<details><span id="gg-mention-0">x</span></details>\none\ntwo');
    expect(root.querySelector('details, span[id]')).toBeNull();
    expect(chips(root)).toHaveLength(0);
    expect(root.textContent).toContain('<details>');
    expect(root.querySelectorAll('br')).toHaveLength(2);
    expect(blockPlainText(parseMarkdownToBlocks('t', 'one\ntwo')[0]!)).toBe('one\ntwo');
  });

  it('paints an image as a link to its source, never as an image', () => {
    const root = rendered('![截图](shots/a.png)');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('a.gg-md-image')?.getAttribute('href')).toBe('shots/a.png');
    // A row's height is known before it paints: no slot a picture would later fill (only an App page's document has them).
    expect(root.querySelector('[data-gg-image]')).toBeNull();
    expect(root.textContent).toBe('截图');
  });

  it('continues ids from startN (streaming tails)', () => {
    expect(parseMarkdownToBlocks('t', 'a\n\n$$\nx\n$$', undefined, 7).map((block) => block.id)).toEqual([
      't#7',
      't#8',
    ]);
  });
});

// ── Math: both delimiter families, both modes ────────────────────────────────

describe('LaTeX reaches the document model as math, not as text', () => {
  it('inline $…$ is typeset in the run, and its source is what a reader gets', () => {
    const blocks = parseMarkdownToBlocks('t', 'Energy is $E = mc^2$ here.', nullProvider);
    const root = rendered('Energy is $E = mc^2$ here.', nullProvider);
    expect(root.querySelectorAll('.katex')).toHaveLength(1);
    // The source stays for a reader, as the formula's accessible name and as hidden text for a copied selection,
    // without a MathML element (@@@no-mathml in session-shared markdown/dialect.ts).
    expect(root.querySelector('.katex')?.getAttribute('role')).toBe('math');
    expect(root.querySelector('.katex')?.getAttribute('aria-label')).toBe('E = mc^2');
    expect(root.querySelector('.katex-mathml')?.textContent).toBe('E = mc^2');
    expect(root.querySelector('math, annotation')).toBeNull();
    expect(blocks.map(blockPlainText)).toEqual(['Energy is E = mc^2 here.']);
    // The state this replaced: a mention chip labelled '∑ math'. Reading for it
    // by name is what makes this a regression test rather than a smoke test.
    expect(mentionLabels(root)).not.toContain('∑ math');
  });

  it('display $$…$$ becomes a math block, not a paragraph of LaTeX', () => {
    const blocks = parseMarkdownToBlocks('t', 'Before\n\n$$\n\\frac{a}{b}\n$$\n\nAfter');
    const math = blocks.filter((block): block is MathBlock => block.kind === 'math');
    expect(math).toHaveLength(1);
    expect(math[0]!.tex.trim()).toBe('\\frac{a}{b}');
    // A text run still holding the source would mean a second math path is live.
    expect(htmlBlocks(blocks).map((block) => block.text)).toEqual(['Before', 'After']);
  });

  it('LaTeX-native \\(…\\) and \\[…\\] parse the same as the dollar forms', () => {
    const dollars = parseMarkdownToBlocks('t', 'Energy is $E = mc^2$\n\n$$\n\\frac{a}{b}\n$$');
    const latex = parseMarkdownToBlocks('t', 'Energy is \\(E = mc^2\\)\n\n\\[\n\\frac{a}{b}\n\\]');

    const shape = (blocks: ReturnType<typeof parseMarkdownToBlocks>) =>
      blocks.map((block) => (block.kind === 'math' ? `math:${block.tex.trim()}` : `${block.kind}:${blockPlainText(block)}`));

    expect(shape(latex)).toEqual(shape(dollars));
    expect(shape(latex)).toEqual(['html:Energy is E = mc^2', 'math:\\frac{a}{b}']);
  });

  it('leaves LaTeX inside code spans and fences alone', () => {
    const root = rendered('Write `\\(x\\)` to get math.', nullProvider);
    expect(root.querySelector('.katex')).toBeNull();
    expect(Array.from(root.querySelectorAll('code')).map((code) => code.textContent)).toEqual(['\\(x\\)']);

    const fenced = parseMarkdownToBlocks('t', '```\n\\[ x \\]\n```');
    expect(htmlBlocks(fenced)[0]!.html).toContain('<pre><code>\\[ x \\]\n</code></pre>');
  });

  it('carries the source into the plain-text mirror rather than dropping it', () => {
    const blocks = parseMarkdownToBlocks('t', 'Ratio $\\frac{a}{b}$\n\n$$\nx^2\n$$');
    expect(blocks.map(blockPlainText)).toEqual(['Ratio \\frac{a}{b}', 'x^2']);
  });
});

describe('documentToHtml: a whole document\'s code blocks', () => {
  it('a code block gets a head with its language; a diagram is the box it is drawn in and display math keeps none', () => {
    const html = documentToHtml('```bash\nx\n```\n\n```mermaid\ngraph TD\n```\n\n$$\nx^2\n$$', { trust: 'chat' });
    const box = document.createElement('div');
    box.innerHTML = html;
    expect([...box.querySelectorAll('.gg-md-code-head > span')].map((span) => span.textContent)).toEqual(['bash']);
    expect(box.querySelector('pre > code.language-mermaid')?.closest('.gg-md-code')).toBeNull();
    expect(box.querySelector('.gg-md-figure.gg-md-mermaid[data-gg-figure="mermaid"] > pre > code')?.textContent).toBe('graph TD\n');
    // A page that draws diagrams only keeps the other fences as the code they are.
    box.innerHTML = documentToHtml('```svg\n<svg/>\n```\n\n```mermaid\ngraph TD\n```', { trust: 'chat', figures: ['mermaid'] });
    expect([...box.children].map((child) => child.className)).toEqual(['gg-md-code', 'gg-md-figure gg-md-mermaid']);
  });

  it('keeps a formula\'s closing punctuation on its line when the page marks source lines', () => {
    const box = document.createElement('div');
    box.innerHTML = documentToHtml('记作 $n_{c,m}$。下一句', { trust: 'document', sourceLines: true });
    const bound = box.querySelector<HTMLElement>('p > span[style="white-space:nowrap"]')!;
    expect([bound.querySelectorAll('.katex').length, bound.lastElementChild!.textContent]).toEqual([1, '。']);
    // The punctuation still says which line of the file it is on.
    expect(bound.lastElementChild!.getAttribute('data-file-source-start')).toBe('1');
    expect(bound.nextElementSibling!.textContent).toBe('下一句');
  });
});

describe('standalone chat details', () => {
  const compact = '<details><summary>Title</summary>**Body**</details>';
  it('enables disclosures only in the transcript, keeping ordinary chat and previews literal', () => {
    const text = 'Before\n' + compact + '\nAfter';
    const root = rendered(text);
    expect(root.querySelector('details:not([open]) > summary:first-child')?.textContent).toBe('Title');
    expect(root.querySelector('details strong')?.textContent).toBe('Body');
    expect(root.querySelector('details + p')?.textContent).toBe('After');
    for (const options of [{}, { hardBreaks: true }, { keepImageNodes: true, frontmatter: true }]) {
      const other = document.createElement('div');
      other.innerHTML = documentToHtml(text, { trust: 'chat', ...options });
      expect(other.querySelector('details,summary')).toBeNull();
      expect(other.textContent).toContain(compact);
    }
    const preview = document.createElement('div');
    preview.innerHTML = sourcePreview(text).html;
    expect(preview.querySelector('summary')).toBeNull();
    expect(preview.textContent).toContain(compact);
    expect(documentToHtml(compact, { trust: 'document' })).toContain('<details>');
  });

  it('resolves reference links across disclosures, including inside the body', () => {
    const root = rendered('[Source][ref]\n\n<details><summary>Notes</summary>[Inside][ref]</details>\n\n[ref]: https://example.com');
    expect(root.querySelector(':scope > p > a')?.getAttribute('href')).toBe('https://example.com');
    expect(root.querySelector('details a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('shares footnotes and definitions between the body and the surrounding paragraphs', () => {
    const root = rendered([
      'Before[^a]', '', '<details><summary>Notes</summary>', 'Inside[^a]', '',
      '[ref]: https://example.com', '</details>', '', '[After][ref]', '', '[^a]: Footnote text',
    ].join('\n'));
    expect(root.querySelectorAll('sup a')).toHaveLength(2);
    expect(root.querySelector('details sup a')).not.toBeNull();
    expect(root.querySelector('li')?.textContent).toContain('Footnote text');
    expect(root.querySelector('details + p a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('keeps authored thematic breaks and nested references at their original depth', () => {
    const root = rendered([
      '***', '<details><summary>Outer</summary>', '***', '<details><summary>Inner</summary>[Link][ref]</details>',
      '</details>', '***', '', '[ref]: https://example.com',
    ].join('\r\n'));
    expect(root.querySelectorAll(':scope > hr')).toHaveLength(2);
    expect(root.querySelectorAll('details > hr')).toHaveLength(1);
    expect(root.querySelector('details details a')?.getAttribute('href')).toBe('https://example.com');
  });

  it.each([
    '<details><summary>Unclosed nested</summary>\nInner',
    '<details open><summary>Attributed</summary>\nInner\n</details>',
    '<details>\nInner\n</details>',
    '<details><summary>Nested</summary>\nInner\n</summary>',
  ])('leaves malformed nesting readable: %s', inner => {
    const root = rendered('<details><summary>Outer</summary>\n' + inner + '\n</details>\n\nFollowing text');
    expect(root.querySelector('details')).toBeNull();
    expect(root.textContent).toContain('Inner');
    expect(root.textContent).toContain('Following text');
  });

  it.each([
    'Example: ' + compact, compact + ' after', '\x60' + compact + '\x60', '    ' + compact,
    '~~~html\n' + compact + '\n~~~', '<details open><summary>Title</summary>Body</details>',
    '<details><summary class="foo">Title</summary>Body</details>',
    '<details>first<summary>Title</summary>Body</details>',
    '<details><summary> </summary>Body</details>',
    '<details><summary>Title</summary>\n\nBody\n\nAfter',
  ])('leaves examples and malformed disclosures alone: %s', text => {
    const root = rendered(text);
    expect(root.querySelector('details,summary')).toBeNull();
    expect(root.textContent).toContain('Body');
  });

  it('keeps fenced closing examples, inert HTML and restricted links inside the fold', () => {
    const root = rendered('<details>\n<summary>Read</summary>\n\n~~~html\n</details>\n~~~\n\n<b>literal</b> [unsafe](javascript:alert)\n\n</details>\nTail');
    expect(root.querySelector('details code')?.textContent).toContain('</details>');
    expect(root.querySelector('details')?.textContent).toContain('<b>literal</b>');
    expect(root.querySelector('b,a[href^="javascript:"]')).toBeNull();
    expect(root.querySelector('details + p')?.textContent).toBe('Tail');
  });
});

it('applies file access readings inside a fold and keeps a nested page fence as copyable code', () => {
  const link = 'gugu-file://11111111-1111-4111-8111-111111111111';
  const text = '<details><summary>Sources</summary>\n[notes](' + link + ')\n\n~~~html-render\n<p>Example</p>\n~~~\n</details>';
  const files = { readings: new Map([[link, { name: null, reason: 'No access' }]]), unreadable: 'File unavailable' };
  const blocks = htmlBlocks(parseMarkdownToBlocks('reply', text, undefined, 0, undefined, files));
  expect(blocks).toHaveLength(1);
  expect(blocks[0]?.fileLinks).toEqual([link]);
  const root = document.createElement('div');
  root.innerHTML = blocks[0]!.html;
  expect(root.querySelector('details [data-unavailable=true]')?.getAttribute('title')).toBe('No access');
  expect(root.querySelector('details pre')?.textContent).toContain('<p>Example</p>');
  expect(root.querySelector('iframe,[data-gg-figure]')).toBeNull();
});
