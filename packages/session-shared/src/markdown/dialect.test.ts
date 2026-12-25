import type { Nodes, Root } from 'mdast';
import rehypeSanitize from 'rehype-sanitize';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import {
  githubSlug,
  MARKDOWN_SANITIZE_SCHEMA,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  normalizeMarkdownSource,
  parseMarkdown,
  type MarkdownDialectOptions,
} from './dialect';

type HastTree = { tagName?: string; value?: string; properties?: { className?: string[]; role?: string; ariaLabel?: string }; children?: HastTree[] };

function run(text: string, options: MarkdownDialectOptions): Root {
  const processor = unified().use(remarkParse).use(markdownRemarkPlugins(options));
  return processor.runSync(processor.parse(text)) as Root;
}

function collect(tree: Nodes, type: string): Nodes[] {
  const out: Nodes[] = tree.type === type ? [tree] : [];
  if ('children' in tree) for (const child of tree.children) out.push(...collect(child as Nodes, type));
  return out;
}

const textOf = (node: Nodes): string =>
  'value' in node && typeof node.value === 'string'
    ? node.value
    : 'children' in node
      ? node.children.map((c) => textOf(c as Nodes)).join('')
      : '';

describe('markdown dialect', () => {
  it.each([
    ['%USERPROFILE%\\.codex', '%USERPROFILE%\\.codex'],
    ['粘贴 %USERPROFILE%\\.codex 回车', '粘贴 %USERPROFILE%\\.codex 回车'],
    ['C:\\Users\\me\\.codex\\_old\\-x', 'C:\\Users\\me\\.codex\\_old\\-x'],
    ['打开C:\\_a_\\b', '打开C:\\_a_\\b'],
    ['$env:APPDATA\\.gugu and ~\\.ssh', '$env:APPDATA\\.gugu and ~\\.ssh'],
    ['C:\\$Recycle.Bin costs $5', 'C:\\$Recycle.Bin costs $5'],
    ['del C:\\temp\\*', 'del C:\\temp\\*'],
    ['**C:\\me\\.codex**', 'C:\\me\\.codex'],
    // Markdown escapes stay escapes.
    ['snake\\_case 1\\. \\*x\\*', 'snake_case 1. *x*'],
    ['C:\\temp then snake\\_case', 'C:\\temp then snake_case'],
    ['C:\\\\Users\\\\me\\\\.codex', 'C:\\Users\\me\\.codex'],
    ['100%\\_x', '100%_x'],
  ])('keeps the backslashes of a Windows path: %s', (source, shown) => {
    const tree = run(source, { trust: 'chat' });
    expect(textOf(tree)).toBe(shown);
    expect(collect(tree, 'emphasis')).toEqual([]);
  });

  it('leaves a Windows path in code as written', () => {
    expect(textOf(run('`C:\\me\\.codex`', { trust: 'chat' }))).toBe('C:\\me\\.codex');
  });

  it('closes emphasis next to CJK punctuation (plain CommonMark leaves it literal)', () => {
    const source = '**重要提示（Important）：**请注意';
    expect(collect(parseMarkdown(source), 'strong').map(textOf)).toEqual(['重要提示（Important）：']);
    const commonmark = unified().use(remarkParse).parse(source) as Root;
    expect(collect(commonmark, 'strong')).toHaveLength(0);
  });

  it('strikes through only with two tildes: two home paths on a line stay paths (#7199)', () => {
    const paths = '写好本周周报草稿（~/周报.md、~/周报-claude.md）';
    expect(collect(parseMarkdown(paths), 'delete')).toHaveLength(0);
    expect(textOf(parseMarkdown(paths))).toBe(paths);
    expect(collect(parseMarkdown('~~作废~~ 和 ~~删掉~~'), 'delete').map(textOf)).toEqual(['作废', '删掉']);
    expect(collect(parseMarkdown('**不对**~~这一句~~，'), 'delete').map(textOf)).toEqual(['这一句']);
  });

  it('ends a bare URL at CJK sentence punctuation', () => {
    const tree = run('访问 https://example.com/a。然后继续', { trust: 'chat' });
    const [link] = collect(tree, 'link');
    expect(link && 'url' in link ? link.url : null).toBe('https://example.com/a');
    expect(textOf(tree)).toContain('。然后继续');
  });

  it('reads a bare group file link as the same link its markdown form is', () => {
    const id = '3e393e34-4bfb-418f-9909-9bb9aca6970d';
    const urls = (text: string) => collect(run(text, { trust: 'chat' }), 'link').map((node) => ('url' in node ? node.url : ''));
    expect(urls(`图在这里 gugu-file://${id} 请看`)).toEqual([`gugu-file://${id}`]);
    expect(urls(`图在这里 [对比图](gugu-file://${id}) 请看`)).toEqual([`gugu-file://${id}`]);
    // Sentence punctuation after it stays prose (ASCII as GFM leaves it out of an autolink, CJK at the boundary).
    expect(urls(`see gugu-file://${id}.`)).toEqual([`gugu-file://${id}`]);
    const cjk = run(`在 gugu-file://${id}。下一句`, { trust: 'chat' });
    expect(collect(cjk, 'link').map((node) => ('url' in node ? node.url : ''))).toEqual([`gugu-file://${id}`]);
    expect(textOf(cjk)).toContain('。下一句');
    // Two in one line, and a link inside inline code or one that names no file, stay as written.
    expect(urls(`a gugu-file://${id} b gugu-file://${id}`)).toEqual([`gugu-file://${id}`, `gugu-file://${id}`]);
    expect(urls(`\`gugu-file://${id}\` and gugu-file://not-a-file`)).toEqual([]);
  });

  it('reads a bare conversation, message or widget link in prose as a link, as the guide promises', () => {
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', message = '11111111-2222-4333-8444-555555555555';
    const urls = (text: string) => collect(run(text, { trust: 'chat' }), 'link').map((node) => ('url' in node ? node.url : ''));
    expect(urls(`First card: gugu-widget://${message} end`)).toEqual([`gugu-widget://${message}`]);
    expect(urls(`see gugu-chat://${chat}/${message}.`)).toEqual([`gugu-chat://${chat}/${message}`]);
    expect(urls(`群 gugu-chat://${chat}。`)).toEqual([`gugu-chat://${chat}`]);
    expect(urls(`\`gugu-widget://${message}\` and gugu-chat://`)).toEqual([]);
  });

  // Owner 2026-11-15: a session link pasted bare stayed plain text — only gugu-file / gugu-chat / gugu-widget were read.
  it('reads a bare session link as a link, beside the file, chat and widget links it read before', () => {
    const session = 'f531076b-76ad-4186-b6b0-e5f0d8963dba', id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const urls = (text: string) => collect(run(text, { trust: 'chat' }), 'link').map((node) => ('url' in node ? node.url : ''));
    expect(urls(`设计车道：gugu://session/${session}。下一句`)).toEqual([`gugu://session/${session}`]);
    expect(urls(`beta: gugu-beta://session/${session}.`)).toEqual([`gugu-beta://session/${session}`]);
    expect(urls(`gugu-file://${id} gugu-chat://${id} gugu-widget://${id} gugu://session/${session}`))
      .toEqual([`gugu-file://${id}`, `gugu-chat://${id}`, `gugu-widget://${id}`, `gugu://session/${session}`]);
    // What parseGuguLink does not read stays text: no session id, or a scheme that is not gugu's.
    expect(urls('gugu://session/ and guguX://session/x')).toEqual([]);
  });

  // Owner 2026-11-16 / 2026-11-27: `msg:` / `session:` and the first 8+ characters (or the whole id) in a message is a link.
  it('links msg: and session: short ids in a message, as written, and only there', () => {
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', message = '11111111-2222-4333-8444-555555555555';
    const links = (text: string, messageChat?: string) => collect(run(text, { trust: 'chat', messageChat }), 'link')
      .map((node) => [('url' in node ? node.url : ''), textOf(node)]);
    expect(links('看 msg:1A2B3C4D，还有 msg:1a2b3c4d-5e.', chat)).toEqual([
      ['msg:1a2b3c4d', 'msg:1A2B3C4D'], ['msg:1a2b3c4d-5e', 'msg:1a2b3c4d-5e'],
    ]);
    expect(links('车道是 session:4df04861。', chat)).toEqual([['session:4df04861', 'session:4df04861']]);
    // A whole message id is that message's link; a whole session id stays the short id, resolved like a prefix.
    expect(links(`msg:${message} session:${message}`, chat)).toEqual([
      [`gugu-chat://${chat}/${message}`, `msg:${message}`], [`session:${message}`, `session:${message}`],
    ]);
    // Too short, not hex, inside a word, a path or code, or no chat to resolve in: text as written.
    expect(links('msg:1a2b3c4 msg:zzzzzzzz xmsg:1a2b3c4d `msg:1a2b3c4d` a/session:4df04861', chat)).toEqual([]);
    expect(links('msg:1a2b3c4d session:4df04861')).toEqual([]);
  });

  // Owner 2026-11-27: a whole link with a short id in it is no link — a reference is whole, or short.
  it('leaves a conversation link holding a short message id as text', () => {
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const urls = (text: string) => collect(run(text, { trust: 'chat' }), 'link').map((node) => ('url' in node ? node.url : ''));
    expect(urls(`see gugu-chat://${chat}/1a2b3c4d.`)).toEqual([]);
  });

  it('keeps raw HTML and images it does not draw literal for chat trust, and parses them for documents', () => {
    const source = 'hi <b>bold</b> ![pic](p.png)';
    const chat = run(source, { trust: 'chat' });
    expect(collect(chat, 'html')).toHaveLength(0);
    expect(collect(chat, 'image')).toHaveLength(0);
    expect(textOf(chat)).toBe('hi <b>bold</b> ![pic](p.png)');

    const document = run(source, { trust: 'document' });
    expect(collect(document, 'html').length).toBeGreaterThan(0);
    expect(collect(document, 'image')).toHaveLength(1);
  });

  it('keeps a group file\'s and a public web address\'s image in chat trust; any other image stays its text', () => {
    const file = 'gugu-file://3118ebd7-4ab7-47a5-a49f-347062317373';
    const chat = run(`![old link](${file}?v=1) ![file](${file}) ![web](https://example.com/p.png) ![lan](http://192.168.1.2/p.png) ![local](http://nas.local/p.png) ![rel](p.png) ![data](data:image/png;base64,AAAA)`, { trust: 'chat' });
    expect(collect(chat, 'image').map((node) => ('url' in node ? node.url : ''))).toEqual([`${file}?v=1`, file, 'https://example.com/p.png']);
    for (const literal of ['![lan](http://192.168.1.2/p.png)', '![local](http://nas.local/p.png)', '![rel](p.png)', '![data](data:image/png;base64,AAAA)']) expect(textOf(chat)).toContain(literal);
  });

  it('drops HTML comments in chat trust wherever they stand, and keeps other raw HTML literal', () => {
    const source = '# t\n\n![a](x.png)\n<!-- top -->\n\n- item\n\n  ![b](y.png)\n  <!-- in a list item -->\n- next\n\ninline<!-- inline -->text <b>bold</b> <!-- a --> <i>i</i>';
    const chat = run(source, { trust: 'chat' });
    expect(textOf(chat)).not.toContain('<!--');
    expect(textOf(chat)).toContain('<b>bold</b>');
    expect(textOf(chat)).toContain('<i>i</i>');
  });

  it('keeps image nodes in chat only for a surface that asks (and never loads them)', () => {
    expect(collect(run('![pic](a.png) <b>x</b>', { trust: 'chat', keepImageNodes: true }), 'image')).toHaveLength(1);
    expect(collect(run('![pic](a.png) <b>x</b>', { trust: 'chat', keepImageNodes: true }), 'html')).toHaveLength(0);
    expect(collect(run('![pic](a.png)', { trust: 'chat' }), 'image')).toHaveLength(0);
  });

  it('turns typed line breaks into breaks only when asked', () => {
    expect(collect(run('one\ntwo', { trust: 'chat', hardBreaks: true }), 'break')).toHaveLength(1);
    expect(collect(run('one\ntwo', { trust: 'chat' }), 'break')).toHaveLength(0);
  });

  it('shows frontmatter as a yaml code block instead of a setext heading', () => {
    const tree = run('---\nname: x\n---\n\n# Title', { trust: 'document', frontmatter: true });
    expect(tree.children[0]).toMatchObject({ type: 'code', lang: 'yaml', value: 'name: x' });
    expect(collect(tree, 'heading')).toHaveLength(1);
  });

  it('parses GFM tables, task lists and math with one grammar', () => {
    const tree = parseMarkdown('| a |\n| - |\n| 1 |\n\n- [x] done\n\n$E=mc^2$');
    expect(collect(tree, 'table')).toHaveLength(1);
    expect(collect(tree, 'listItem')[0]).toMatchObject({ checked: true });
    expect(collect(tree, 'inlineMath')).toHaveLength(1);
  });

  it('keeps Windows drive paths as link targets and still drops other schemes', () => {
    const sanitize = unified().use(rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA);
    const hrefAfter = (href: string) => {
      const tree = { type: 'root', children: [{ type: 'element', tagName: 'a', properties: { href }, children: [] }] };
      const clean = sanitize.runSync(tree as never) as unknown as { children: { properties: { href?: unknown } }[] };
      return clean.children[0]?.properties.href;
    };
    expect(hrefAfter('C:\\Users\\me\\a.md')).toBe('C:\\Users\\me\\a.md');
    expect(hrefAfter('d:/work/a.md')).toBe('d:/work/a.md');
    // 摩擦单 F10: a group's file link keeps its href (dropped before, so the link clicked to nothing).
    const groupFile = 'gugu-file://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(hrefAfter(groupFile)).toBe(groupFile);
    const conversation = 'gugu-chat://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/11111111-2222-4333-8444-555555555555';
    expect(hrefAfter(conversation)).toBe(conversation);
    const session = 'gugu://session/f531076b-76ad-4186-b6b0-e5f0d8963dba';
    expect(hrefAfter(session)).toBe(session);
    // An agent's link to a file on this computer (render-verify #172: dropped, it drew as a link that clicked to nothing).
    expect(hrefAfter('file:///Users/me/%E4%B8%AD.html')).toBe('file:///Users/me/%E4%B8%AD.html');
    expect(hrefAfter('javascript:alert(1)')).toBeUndefined();
    expect(hrefAfter('ab:x')).toBeUndefined();
    // An image may name a group's file (an App page's markdown draws it); no other new scheme reaches an image.
    const srcAfter = (src: string) => {
      const tree = { type: 'root', children: [{ type: 'element', tagName: 'img', properties: { src }, children: [] }] };
      return (sanitize.runSync(tree as never) as unknown as { children: { properties: { src?: unknown } }[] }).children[0]?.properties.src;
    };
    expect(srcAfter(groupFile)).toBe(groupFile);
    expect(srcAfter('gugu-chat://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toBeUndefined();
    expect(srcAfter('javascript:alert(1)')).toBeUndefined();
  });

  // #6950: GitHub's anchors (github-slugger's rule and its numbering of repeats), prefixed by the sanitizer.
  it('slugs heading text the way GitHub does', () => {
    expect(githubSlug('Install Steps')).toBe('install-steps');
    expect(githubSlug('中文 标题')).toBe('中文-标题');
    expect(githubSlug('C++ & Rust: why?')).toBe('c--rust-why');
    expect(githubSlug('API_v2 (beta)')).toBe('api_v2-beta');
    expect(githubSlug('Ünïcödé Title')).toBe('ünïcödé-title');
  });

  it('gives each heading its anchor id once per document, before the sanitizer prefixes it', () => {
    const heading = (tagName: string, value: string) => ({
      type: 'element',
      tagName,
      properties: {},
      children: [{ type: 'text', value }],
    });
    const tree = {
      type: 'root',
      children: [
        heading('h1', 'Heading test 6950'),
        heading('h2', 'Install Steps'),
        heading('h3', '中文 标题'),
        heading('h2', 'Install Steps'),
        heading('h2', 'Install Steps'),
        heading('p', 'Not a heading'),
      ],
    };
    const out = unified().use(markdownRehypePlugins({ trust: 'chat' })).runSync(tree as never) as unknown as {
      children: { properties: { id?: string } }[];
    };
    expect(out.children.map((child) => child.properties.id ?? null)).toEqual([
      'user-content-heading-test-6950',
      'user-content-install-steps',
      'user-content-中文-标题',
      'user-content-install-steps-1',
      'user-content-install-steps-2',
      null,
    ]);
  });

  it('keeps a formula\'s source for a reader without a MathML element: one costs every later insertion a re-style of whole subtrees', () => {
    const math = (className: string[], value: string) => ({ type: 'element', tagName: 'code', properties: { className }, children: [{ type: 'text', value }] });
    const tree = { type: 'root', children: [
      { type: 'element', tagName: 'p', properties: {}, children: [math(['language-math', 'math-inline'], 'x^2')] },
      { type: 'element', tagName: 'pre', properties: {}, children: [math(['language-math', 'math-display'], '\\frac{a}{b}')] },
    ] };
    const out = unified().use(markdownRehypePlugins({ trust: 'chat' })).runSync(tree as never) as unknown as HastTree;
    const tags = new Set<string>();
    const formulas: HastTree[] = [];
    const walk = (node: HastTree) => {
      if (node.tagName) tags.add(node.tagName);
      if (node.properties?.className?.includes('katex')) formulas.push(node);
      node.children?.forEach(walk);
    };
    walk(out);
    expect([...tags].filter((tag) => ['math', 'semantics', 'annotation', 'mrow', 'mi', 'msup', 'mfrac'].includes(tag))).toEqual([]);
    // named by its TeX source for assistive technology; the hidden span carries the same text for a copied selection
    expect(formulas.map((node) => [node.properties?.role, node.properties?.ariaLabel])).toEqual([['math', 'x^2'], ['math', '\\frac{a}{b}']]);
    expect(formulas.map((node) => node.children?.map((child) => [child.properties?.className?.[0], child.children?.[0]?.value ?? null]))).toEqual([
      [['katex-mathml', 'x^2'], ['katex-html', null]],
      [['katex-mathml', '\\frac{a}{b}'], ['katex-html', null]],
    ]);
  });

  it('keeps the punctuation that closes a formula on the formula\'s line', () => {
    const formula = () => ({ type: 'element', tagName: 'code', properties: { className: ['language-math', 'math-inline'] }, children: [{ type: 'text', value: 'x^2' }] });
    const paragraph = (after: string) => {
      const tree = { type: 'root', children: [{ type: 'element', tagName: 'p', properties: {}, children: [formula(), { type: 'text', value: after }] }] };
      return (unified().use(markdownRehypePlugins({ trust: 'chat' })).runSync(tree as never) as unknown as HastTree).children![0].children!;
    };
    const [bound, rest] = paragraph('。下一句');
    expect([bound.tagName, bound.children?.[0]?.properties?.className, bound.children?.[1]?.value]).toEqual(['span', ['katex'], '。']);
    expect(rest.value).toBe('下一句');
    // Words after a formula are ordinary text: the line may break before them.
    expect(paragraph(' is the area')[0].properties?.className).toEqual(['katex']);
  });

  it('rewrites LaTeX-native delimiters to the dollar forms', () => {
    expect(normalizeMarkdownSource('area \\(x^2\\)')).toBe('area $x^2$');
    expect(normalizeMarkdownSource('`\\(kept\\)`')).toBe('`\\(kept\\)`');
  });
});
