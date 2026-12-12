#!/usr/bin/env node
/**
 * Render-verify replay: one self-contained HTML from the browser layer's replay capture (display.browser.contract.test.tsx,
 * VITE_RV_REPLAY). Each confirmed violation is a case played event by event: left, the page dev painted at each step (its
 * DOM and CSS as captured); right, the page the spec owes (the capture of a string or record shape dev draws correctly,
 * or dev's page where the two agree), with the waiting look drawn by the dots component dev had before #4915.
 *
 *   node replay-build.mjs .report/replay-capture.json out.html
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [, , input, output] = process.argv;
if (!input || !output) throw new Error('usage: replay-build.mjs <replay-capture.json> <out.html>');
const capture = JSON.parse(readFileSync(input, 'utf8'));

const LETTERS = {
  start: '开始：我发出第一条消息，agent 开始这一轮', T: 'agent 开始一次工具调用', K: '工具调用跑完', W: 'agent 出了第一个字', w: '回答又长了一截',
  G: '群里有人 @agent，投递到了宿主', A: 'agent 收下了这条投递', g: '第二条投递到了宿主', a: 'agent 收下第二条投递', E: '这一轮跑完',
  H: '交接：记录写到这一轮，页面改由记录来画', U: '我排了一条消息（待发）', V: '我又排了一条', S: '我发出一条消息（在路上）', R: '宿主拿到了我的消息（等待接收）',
  M: 'agent 收下了我的消息', I: '宿主立刻收下我插的话，运行时把它注入这一轮；agent 还没读到', F: '我的消息发送失败', Y: '我原地重发', P: 'agent 请求审批', Q: '我回答了审批', X: '我停止了这一轮', Z: '这一轮出错结束',
  B: '我回退到我的消息之前', N: 'agent 往群里发消息', D: '发群完成', O: '重新打开页面（刷新）',
};

// The waiting look as dev drew it before #4915 (InputSendStatus, receiving; tokens.css gg-receive-wave), from 5209ead6ba7^.
const DOTS_CSS = `@keyframes gg-receive-wave { 0%, 60%, 100% { transform: translateY(0); opacity: .45; } 30% { transform: translateY(-2px); opacity: 1; } }
.gg-receive-dot { animation: gg-receive-wave 1.05s ease-in-out infinite; }`;

const cases = capture.cases.map((c) => {
  // The page after the last step is painted once more with no step: not an event.
  const steps = c.steps.filter((s, i) => i === 0 || s.letter !== 'mount');
  return { name: c.name, rule: c.rule, saw: c.saw, status: c.status, note: c.note, focus: c.focus ?? [], specFocus: c.specFocus, dots: !!c.dots, string: c.string,
    steps: steps.map((s, i) => ({ letter: i === 0 ? 'start' : s.letter, html: s.html, scroll: s.scroll, findings: s.findings.map((f) => `${f.rule}: ${f.detail}`) })),
    expected: Object.fromEntries(Object.entries(c.expected ?? {}).map(([k, s]) => [k, { html: s.html, scroll: s.scroll }])) };
});

const data = JSON.stringify({ code: capture.code, css: capture.css.replace(/:root\b/g, ':host'), dots: DOTS_CSS, letters: LETTERS, cases })
  .replace(/</g, '\\u003c');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>render-verify 违反回放</title>
<style>
  :root { --fg: #1f2328; --muted: #6b7280; --line: #e5e7eb; --bad: #d92d20; --good: #079455; --bg: #f7f7f8; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.55 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; color: var(--fg); background: var(--bg); }
  .app { display: grid; grid-template-columns: 1fr 300px; min-height: 100vh; }
  main { padding: 16px 20px; overflow: auto; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: var(--muted); font-size: 13px; margin: 0 0 2px; }
  .saw { margin: 8px 0; padding: 8px 12px; background: #fff; border-left: 3px solid var(--bad); }
  .cols { display: grid; grid-template-columns: repeat(2, 480px); gap: 16px; margin-top: 12px; }
  .col h2 { font-size: 14px; margin: 0 0 6px; display: flex; gap: 8px; align-items: baseline; }
  .col h2 small { color: var(--muted); font-weight: 400; }
  .frame { width: 480px; height: 640px; overflow: hidden; background: #fff; border: 1px solid var(--line); border-radius: 8px; position: relative; }
  .frame > .page { width: 640px; height: 853px; transform: scale(.75); transform-origin: 0 0; }
  .frame.bad { border-color: var(--bad); box-shadow: 0 0 0 2px #fecdca; }
  .rv-box { position: absolute; z-index: 5; border: 3px solid var(--rv-mark); border-radius: 8px; pointer-events: none; }
  .rv-tag { position: absolute; right: -3px; top: -22px; background: var(--rv-mark); color: #fff; font: 600 12px/18px sans-serif; padding: 1px 6px; border-radius: 4px; white-space: nowrap; }
  .rv-box.ghost { border-style: dashed; background: rgba(217,45,32,.06); }
  .ghost-text { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); color: var(--bad); font: 600 13px/18px sans-serif; }
  .frame.measure { position: absolute; visibility: hidden; left: 0; top: 0; }
  .col { position: relative; }
  .verdict { margin-top: 6px; min-height: 40px; font-size: 13px; }
  .verdict .bad { color: var(--bad); font-weight: 600; }
  .verdict details { color: var(--muted); font-size: 12px; margin-top: 4px; }
  .verdict .good { color: var(--good); font-weight: 600; }
  .events { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 4px; }
  .ev { padding: 2px 8px; border-radius: 12px; border: 1px solid var(--line); background: #fff; font-family: ui-monospace, Menlo, monospace; cursor: pointer; }
  .ev.done { background: #eef2ff; }
  .ev.now { background: #1f2328; color: #fff; }
  .ev.violation { border-color: var(--bad); }
  .now-note { font-size: 13px; color: var(--muted); }
  .note { margin-top: 12px; font-size: 13px; color: var(--muted); max-width: 976px; }
  aside { border-left: 1px solid var(--line); padding: 16px; background: #fff; position: sticky; top: 0; height: 100vh; overflow: auto; }
  aside h3 { font-size: 13px; margin: 14px 0 6px; color: var(--muted); font-weight: 600; }
  select, .b { width: 100%; font: inherit; }
  .b { padding: 6px 8px; border: 1px solid var(--line); background: #fff; border-radius: 6px; cursor: pointer; }
  .b:hover { background: #f3f4f6; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px; }
  input[type=range] { width: 100%; margin-top: 10px; }
  .pos { font-size: 12px; color: var(--muted); }
  .seg { display: flex; gap: 4px; margin-top: 6px; }
  .seg button { flex: 1; font: inherit; font-size: 12px; padding: 3px; border: 1px solid var(--line); background: #fff; border-radius: 6px; cursor: pointer; }
  .seg button.on { background: #1f2328; color: #fff; }
  aside p, aside li { font-size: 12px; color: var(--muted); }
  code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
</style></head>
<body>
<div class="app">
  <main>
    <h1 id="title"></h1>
    <p class="meta" id="rule"></p>
    <p class="meta" id="status"></p>
    <div class="saw" id="saw"></div>
    <div class="events" id="events"></div>
    <div class="now-note" id="nowNote"></div>
    <div class="cols">
      <div class="col"><h2>dev 实际 <small>浏览器层在真实页面里逐步捕获的 DOM 与 CSS</small></h2><div class="frame" id="devFrame"></div><div class="frame measure" id="measure"></div><div class="verdict" id="devVerdict"></div></div>
      <div class="col"><h2>规格应为 <small>按规格（gugu-dev agent-dm-rendering/spec.md）推出的结果</small></h2><div class="frame" id="specFrame"></div><div class="verdict" id="specVerdict"></div></div>
    </div>
    <div class="note" id="note"></div>
  </main>
  <aside>
    <h3>违反</h3>
    <select id="caseSel"></select>
    <h3>回放</h3>
    <div class="grid2"><button class="b" id="play">▶ 播放</button><button class="b" id="step">⏭ 下一个事件</button></div>
    <div class="grid2"><button class="b" id="restart">⏮ 从头</button><button class="b" id="toEnd">⏩ 到结尾</button></div>
    <input type="range" id="scrub" min="0" step="1" />
    <div class="pos" id="pos"></div>
    <div class="seg" id="speeds"></div>
    <h3>怎么看</h3>
    <ol>
      <li>每一段是一条违反，用穷举找到的最短事件串；上面一排是事件，点哪个就跳到哪一步。</li>
      <li>左栏每一步都是真实页面组件画出来的 DOM，原样捕获，没有另画。</li>
      <li>右栏和左栏不同的步骤，是用 dev 画对了的那条事件串或记录形状捕获的；画不出来的写在下面的说明里。等待接收一律用 #4915 之前的三点组件。</li>
      <li>走到违反那一步，左栏出错的元素标红，并写出违反的规则；右栏同一元素标绿。</li>
    </ol>
    <p id="code"></p>
  </aside>
</div>
<script>
const DATA = ${data};
const $ = (id) => document.getElementById(id);
let ci = 0, si = 0, timer = null, speed = 1;

function mount(frame, html, scroll, opts) {
  frame.innerHTML = '';
  const page = document.createElement('div');
  page.className = 'page';
  frame.append(page);
  const root = page.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = DATA.css + '\\n' + DATA.dots;
  root.append(style);
  const holder = document.createElement('div');
  holder.innerHTML = html.replace('position: fixed;', 'position: relative;');
  root.append(holder);
  const host = holder.firstElementChild;
  if (opts.dots) for (const said of host.querySelectorAll('[data-rv-stage="waiting"]')) {
    const ring = said.querySelector('svg.gg-ring-march');
    if (!ring) continue;
    const dots = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const a of ['width', 'height', 'viewBox', 'style']) if (ring.getAttribute(a)) dots.setAttribute(a, ring.getAttribute(a));
    dots.setAttribute('data-send-state', 'receiving');
    dots.innerHTML = [3, 7.5, 12].map((x, i) => '<circle cx="' + x + '" cy="7.5" r="1.3" fill="currentColor" class="gg-receive-dot" style="animation-delay:' + i * 140 + 'ms"></circle>').join('');
    ring.replaceWith(dots);
  }
  const scroller = [...host.querySelectorAll('*')].find((el) => /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 4);
  if (scroller) scroller.scrollTop = scroll;
  // The mark is a box drawn over the frame around what the element paints (its rows are absolutely placed, so the
  // element's own box may be empty): the union of its painted descendants.
  const marked = opts.focus ? found(host, opts.focus) : [];
  if (opts.mark) marked.forEach((r, i) => drawBox(frame, r, opts.mark, i === 0 ? opts.tag : ''));
  return marked;
}

/** What the focus selectors paint: per element, the union of its painted descendants (its rows are absolutely placed, so
 * its own box may be empty), and its text. */
function found(host, focus) {
  const out = [];
  for (const sel of focus) for (const el of host.querySelectorAll(sel)) {
    if (el.parentElement && el.parentElement.closest(sel)) continue;
    const rects = [el, ...el.querySelectorAll('*')].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 1 && r.height > 1);
    if (!rects.length) continue;
    const bubble = el.querySelector('[aria-label]');
    out.push({ left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)), right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.max(...rects.map((r) => r.bottom)), text: (bubble && bubble.getAttribute('aria-label')) || el.textContent.trim().slice(0, 80) });
  }
  return out;
}

function drawBox(frame, r, color, tag, ghost) {
  const at = frame.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'rv-box' + (ghost ? ' ghost' : '');
  box.style.cssText = 'left:' + (r.left - at.left - 4) + 'px;top:' + (r.top - at.top - 4) + 'px;width:' + (r.right - r.left + 8) + 'px;height:' + (r.bottom - r.top + 8) + 'px;--rv-mark:' + color;
  if (ghost) { const t = document.createElement('div'); t.className = 'ghost-text'; t.textContent = ghost; box.append(t); }
  if (tag) { const t = document.createElement('span'); t.className = 'rv-tag'; t.textContent = tag; box.append(t); }
  frame.append(box);
}

function render() {
  const c = DATA.cases[ci];
  const last = c.steps.length - 1;
  const s = c.steps[si];
  const violation = si === last;
  $('title').textContent = (ci + 1) + '. ' + c.name;
  $('rule').textContent = '违反：' + c.rule;
  $('status').textContent = '产品：' + c.status + ' · 最短事件串：' + c.string;
  $('saw').textContent = '用户会看到：' + c.saw;
  $('note').textContent = '说明：' + c.note;
  $('events').innerHTML = '';
  c.steps.forEach((st, i) => {
    const b = document.createElement('span');
    b.className = 'ev' + (i < si ? ' done' : '') + (i === si ? ' now' : '') + (i === last ? ' violation' : '');
    b.textContent = st.letter === 'start' ? '开始' : st.letter;
    b.title = DATA.letters[st.letter] || st.letter;
    b.onclick = () => { stop(); si = i; render(); };
    $('events').append(b);
  });
  $('nowNote').textContent = '第 ' + si + ' 步：' + (DATA.letters[s.letter] || s.letter) + (violation ? '\u3000← 违反在这一步' : '');
  const devMarked = mount($('devFrame'), s.html, s.scroll, { focus: c.focus, mark: violation ? '#d92d20' : '', tag: violation ? c.rule.split('：')[0] : '' }).length;
  // Gone at the violation: where it stood a step before, drawn as a ghost with what it said.
  if (violation && !devMarked && si > 0) {
    const before = mount($('measure'), c.steps[si - 1].html, c.steps[si - 1].scroll, { focus: c.focus });
    const shift = $('measure').getBoundingClientRect().top - $('devFrame').getBoundingClientRect().top;
    const left = $('measure').getBoundingClientRect().left - $('devFrame').getBoundingClientRect().left;
    before.forEach((r, i) => drawBox($('devFrame'), { left: r.left - left, right: r.right - left, top: r.top - shift, bottom: r.bottom - shift }, '#d92d20',
      i === 0 ? c.rule.split('：')[0] : '', '原来在这里：' + r.text));
    $('measure').innerHTML = '';
  }
  const e = c.expected[String(si)];
  // The spec's page is marked only where it is drawn as the spec owes (a capture of its own, or the dots).
  const drawable = !!e || c.dots;
  mount($('specFrame'), e ? e.html : s.html, e ? e.scroll : s.scroll, { dots: true, focus: c.specFocus || c.focus, mark: violation && drawable ? '#079455' : '', tag: violation && drawable ? '应为' : '' });
  $('devFrame').classList.toggle('bad', violation);
  $('devVerdict').innerHTML = violation ? '<span class="bad">✗ ' + c.rule + '</span>' + (devMarked ? '' : '（出错的元素在这一步已经不在页面上：虚线框是它上一步的位置）')
    + (s.findings.length ? '<details><summary>浏览器层的原始记录</summary>' + s.findings.map((f) => f.replace(/</g, '&lt;')).join('<br>') + '</details>' : '') : '';
  $('specVerdict').innerHTML = !violation ? (e ? '这一步右栏用的是规格的结果' : '')
    : drawable ? '<span class="good">✓ 规格应为</span>' + (e ? '（真实页面按规格的事件串 / 记录形状捕获）' : '（三点组件替换了圈，其余照 dev）')
    : '<span class="bad">右栏画不出：</span>现有组件没有规格要的画法，右栏照抄 dev，应为的样子见下面的说明。';
  $('scrub').max = last;
  $('scrub').value = si;
  $('pos').textContent = '事件 ' + si + ' / ' + last;
  $('play').textContent = timer ? '⏸ 暂停' : '▶ 播放';
}
function stop() { if (timer) { clearInterval(timer); timer = null; } }
function next() { const last = DATA.cases[ci].steps.length - 1; if (si < last) { si += 1; render(); } else { stop(); render(); } }
$('play').onclick = () => { if (timer) { stop(); render(); return; } if (si >= DATA.cases[ci].steps.length - 1) si = 0; timer = setInterval(next, 1400 / speed); render(); };
$('step').onclick = () => { stop(); next(); };
$('restart').onclick = () => { stop(); si = 0; render(); };
$('toEnd').onclick = () => { stop(); si = DATA.cases[ci].steps.length - 1; render(); };
$('scrub').oninput = (ev) => { stop(); si = Number(ev.target.value); render(); };
DATA.cases.forEach((c, i) => { const o = document.createElement('option'); o.value = i; o.textContent = (i + 1) + '. ' + c.name; $('caseSel').append(o); });
$('caseSel').onchange = (ev) => { stop(); ci = Number(ev.target.value); si = 0; render(); };
for (const v of [0.5, 1, 2]) { const b = document.createElement('button'); b.textContent = v + '×'; b.className = v === 1 ? 'on' : ''; b.onclick = () => { speed = v; for (const x of $('speeds').children) x.className = x === b ? 'on' : ''; if (timer) { stop(); timer = setInterval(next, 1400 / speed); } render(); }; $('speeds').append(b); }
$('code').innerHTML = '<code>' + DATA.code.replace('[render-verify] ', '') + '</code>';
render();
</script>
</body></html>`;
writeFileSync(output, html);
console.warn(`[render-verify replay] ${cases.length} cases → ${output} (${(html.length / 1024).toFixed(0)} KB)`);
