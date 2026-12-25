/**
 * The how-to guides both phones' agents read on demand: the desktop's `guide_read` (gugu-guide-tool.ts), same name, arguments
 * and answers. Read only when needed, so an ordinary answer neither pays for a guide nor is shaped by it. The text is the
 * phone's own (one 340px column inside a reply); no Node import here, because the iPhone runs this file in JavaScriptCore.
 */
export const PHONE_GUIDE_RULE = "Asked for a finished page, dashboard, report or chart, first call guide_read with topic pages, then follow it. An ordinary question, a few points or a small table needs neither a page nor the guide."

const guides = [{ topic: 'pages', about: 'Make a page, dashboard, report or chart that shows inside your reply', text: `To draw a chart or make a page, put one \`\`\`html-render code block in your answer, and never name it in your words.
What the person typed on the task page is answered by your final reply alone, without message_send. Only a gugu_delivery from a chat is answered through message_send, with the block in its text.
It shows 340px wide: static HTML that starts with <style>*{box-sizing:border-box} and your short rules</style>, one column, nothing wider than its parent, no scripts, outside images or fonts, under 5000 characters and 1400px tall, closed by \`\`\` on its own line. A chart alone has no background and text in var(--fg).
A page, dashboard or report must look published. When the person names any colour, style or layout, design all of it from their words and use neither look below.
Otherwise a dashboard or report has: root background #f5f8f5, text #152a25, 20px padding, 20px radius; a small letter-spaced #16785b label in the reader's language, a bold 28px title and one #6f817a line that name only the subject and the period, no findings or counts; the main point in a #173f36 band with white text; then white cards with a 1px #e2e9e4 border and 14px radius, large figures, small tinted tags. #16785b marks good or rising, #c45148 bad or falling; bars of one chart share one card, one bar per item: name and number on one line, the bar on its own line below, its length true to the number.
A trend over months is one card with an inline SVG, viewBox 0 0 300 130: one 3px #16785b line with dots, heights measured from 0, the first and last value written above their dots, inside the frame, short month names below.
Work out every percentage from the raw data and check it again before you write it; when unsure, give only the difference in amount. Answer what was asked and stop: no side remarks on which item is the largest, how many groups there are or how the others did. Name a change by its two months, like July to December, with no remarks on how anything was drawn or worked out.
Things being compared get one card each: name left and price right, tags, who it suits in bold, then the reason and the catch; specs follow in one small table (table-layout:fixed; overflow-wrap:anywhere), not in bars.
A person's home page has its own look: root background #f6f5f0, text #1c211f, 24px 20px padding, 20px radius, one wrapper div carries that background and everything sits straight on it: no white (#fff) anywhere, no cards, no dark band.
In order: a small #62685f line with a green dot (role, city); a row with, on the left, a 38px bold greeting on three separate lines (Hello, / I'm / name; 你好， / 我是 / 名字), the name in italic serif, and on the right this portrait, copied exactly: <svg viewBox="0 0 120 120" width="130"><circle cx="97" cy="23" r="22" fill="#b8ee68"/><circle cx="58" cy="64" r="54" fill="#d8e3cf"/><path d="M19 101a40 34 0 0 1 78 0a54 54 0 0 1-78 0z" fill="#4f7a62"/><circle cx="58" cy="47" r="22" fill="#f9f8f1"/><circle cx="51" cy="46" r="1.8" fill="#1c211f"/><circle cx="65" cy="46" r="1.8" fill="#1c211f"/><path d="M52 54q6 5 12 0" fill="none" stroke="#1c211f" stroke-width="2" stroke-linecap="round"/></svg>; under the row, full width, one #686d66 paragraph; a 28px heading like Recent work (最近做的一些事), each a cover 160px high (#d5e2ca, then #ddd6ed) with a #f9f8f1 sheet 20px in from its edges with 10px radius, holding a short serif headline, two grey lines and a whole 76px circle (#a9d674, #a795d0) inside its lower right corner, clear of the words; under the cover the project name in bold, a grey sentence about it, and the year; experience as rows, years in grey on one line, divided by 1px #d9dad2 lines; last a #b8ee68 block with 20px radius, a 30px invitation and the email in a #1c211f pill with white text.
Page and words are all in the language of the person's own message, whatever your name is. Around a page write only one or two sentences and any answer that was asked for.` }]

const answer = (text) => ({ content: [{ type: 'text', text }], details: {} })

export const phoneGuideTool = () => ({
  name: 'guide_read', label: 'Read a guide', description: "Read one how-to guide in full; without a topic, the guides there are, one line each.",
  parameters: { type: 'object', properties: { topic: { type: 'string', minLength: 1 } }, additionalProperties: false },
  execute: async (_callId, { topic }) => {
    if (!topic) return answer(JSON.stringify(guides.map(({ topic, about }) => ({ topic, about }))))
    const guide = guides.find((entry) => entry.topic === topic)
    if (!guide) throw new Error(`no guide named ${topic}; guide_read without a topic lists them`)
    return answer(guide.text)
  },
})
