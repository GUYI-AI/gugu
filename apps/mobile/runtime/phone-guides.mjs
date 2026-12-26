/**
 * The how-to guides both phones' agents read on demand: the desktop's `guide_read` (gugu-guide-tool.ts), same name, arguments
 * and answers. Read only when needed, so an ordinary answer neither pays for a guide nor is shaped by it. The text is the
 * phone's own (one 340px column inside a reply); no Node import here, because the iPhone runs this file in JavaScriptCore.
 */
export const PHONE_GUIDE_RULE = "Asked for a finished page, dashboard, report, checklist, plan or chart, put it in your reply, not in a file unless a file is asked for: first call guide_read with topic pages, then follow it. An ordinary question, a few points or a small table needs neither a page nor the guide."

const guides = [{ topic: 'pages', about: 'make a page, home page, dashboard, report, checklist or chart that shows inside your reply, with no file', text: `To draw a chart or make a page, put one \`\`\`html-render code block in your answer, and never name it in your words.
What the person typed on the task page is answered by your final reply alone, without message_send. Only a gugu_delivery from a chat is answered through message_send, with the block in its text.
It shows 340px wide: static HTML that starts with <style>*{box-sizing:border-box} and your short rules</style>, one column, nothing wider than its parent, no scripts, outside images or fonts, rules only for classes you name, never for every div, span, b or table, under 5000 characters and 1400px tall, closed by \`\`\` on its own line.
Every page must look published: no emoji, headings unnumbered. When the person names any colour, style or layout, design all of it from their words and use neither look below.
Otherwise every page except a person's home page has: root background #f5f8f5, text #152a25, 20px padding, 20px radius; a small letter-spaced #16785b label (旅行清单, never TRAVEL CHECKLIST, for someone who writes Chinese), a bold 28px title and one #6f817a line that name only the subject and the period, no findings or counts; the main point in a #173f36 band with white text; then white cards with a 1px #e2e9e4 border and 14px radius, small tinted tags.
A checklist or plan goes on with one white card per group or day: a bold heading, then one line per item, after a small #16785b dot or its time in #16785b; nothing that looks like a box to tick, because it cannot be ticked.
A dashboard goes on with four figure cards, two by two, each a small label, a bold 22px figure or name and one small line: the first month's total, the last month's total with its change, what rose most and what to handle first, both with their change. Then the bars, then the line, and last a table card with one row per item: name, first month, last month, change.
#16785b marks good or rising, #c45148 bad or falling.
Draw each set of figures once, in its own card: bars, or a line when a trend is asked for; for each bar the name and number on one line and the bar on its own line below, its width a percentage of its row, 100% for the largest; a trend as an inline SVG, viewBox 0 0 300 100, one 3px #16785b line with dots, heights measured from 0 with the highest point at y 24, the first, last and highest value above their dots, short month names below.
Write only what the material says: no year, size, date, availability or missing part that it does not give.
Work out every percentage from the raw data and check it again before you write it; when unsure, give only the difference in amount. Answer what was asked and stop: no side remarks on which item is the largest, how many groups there are or how the others did. Name a change by its two months, like July to December, with no remarks on how anything was drawn or worked out.
When things are compared, the band first names the one that suits most people, then in one short line each who should take another instead; a need named for one is not given to another anywhere on the page. Things being compared get one card each: name left and price right, tags, who it suits in bold, then the reason and the catch; specs follow in one small table (table-layout:fixed; overflow-wrap:anywhere), not in bars.
A person's home page has its own look: root background #f6f5f0, text #1c211f, 24px 20px padding, 20px radius, one wrapper div carries that background and everything sits straight on it: no white (#fff) anywhere, no cards, no dark band.
In order: a small #62685f line with a green dot (role, city); a row with, on the left, a 38px bold greeting on three separate lines (Hello, / I'm / name; 你好， / 我是 / 名字), the name in italic serif, and on the right this portrait, copied exactly: <svg viewBox="0 0 120 120" width="130"><circle cx="97" cy="23" r="22" fill="#b8ee68"/><circle cx="58" cy="64" r="54" fill="#d8e3cf"/><path d="M19 101a40 34 0 0 1 78 0a54 54 0 0 1-78 0z" fill="#4f7a62"/><circle cx="58" cy="47" r="22" fill="#f9f8f1"/><circle cx="51" cy="46" r="1.8" fill="#1c211f"/><circle cx="65" cy="46" r="1.8" fill="#1c211f"/><path d="M52 54q6 5 12 0" fill="none" stroke="#1c211f" stroke-width="2" stroke-linecap="round"/></svg>; under the row, full width, one #686d66 paragraph; a 28px heading like Recent work (最近做的一些事), each a cover 160px high (#d5e2ca, then #ddd6ed) with a #f9f8f1 sheet 20px in from its edges with 10px radius, holding a 24px serif headline on two lines, a 10px letter-spaced tag under it and a whole 76px circle (#a9d674, #a795d0) inside its lower right corner, clear of the words, and no placeholder bars; under the cover the project name in bold, a grey sentence about it, and the year, 28px before the next; experience as rows, years in grey on one line, divided by 1px #d9dad2 lines; last a #b8ee68 block with 20px radius, a 30px invitation and the email in a #1c211f pill with white text.
With nothing known about the person, the sample is 林知夏 (Zhixia Lin), an independent designer in Shanghai: 日常习惯养成 App (A daily habits app), 2025, cover "Small steps," over "big changes.", tag DAY BY DAY; 独立创作者工作台 (A studio for solo creators), 2024, cover "Make room" over "for ideas.", tag STUDIO NOTE.
Page and words are all in the language of the person's own message, whatever your name is. Around a page write only one or two sentences and any answer that was asked for.` }]

const answer = (text) => ({ content: [{ type: 'text', text }], details: {} })

export const phoneGuideTool = () => ({
  name: 'guide_read', label: 'Read a guide', description: `Read how to do one of these before you do it; topic is its name. ${guides.map(({ topic, about }) => `${topic}: ${about}.`).join(' ')}`,
  parameters: { type: 'object', properties: { topic: { type: 'string', minLength: 1 } }, additionalProperties: false },
  execute: async (_callId, { topic }) => {
    if (!topic) return answer(JSON.stringify(guides.map(({ topic, about }) => ({ topic, about }))))
    const guide = guides.find((entry) => entry.topic === topic)
    if (!guide) throw new Error(`no guide named ${topic}; guide_read without a topic lists them`)
    return answer(guide.text)
  },
})
