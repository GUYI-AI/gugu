// guide_read expert-manager —— 怎么替主人写一个专家。专家存在 identity.experts(expert_save),这里只教写法。

const TEXT = `# Writing an expert for your owner

An expert is a reusable system prompt plus what a person picks it by. The market's experts are the platform's; the ones
you save with expert_save are your owner's own: only your owner and their agents see them, and nothing is published.

## Before writing
- Ask your owner two things when they have not said: what the expert mainly produces (a review, a contract markup, a
  weekly report…) and who it serves. Those decide the profession and the category.
- expert_list first: if a market expert already does this, offer it instead of writing a new one.
- To change one of your owner's experts, expert_get it, change what was asked, and expert_save it whole with its id.

## Fields
- name: what people call it, up to 40 characters, e.g. 合同审查顾问.
- profession: a job title that names the business it serves (交付总监, not 助手).
- category: by what it mainly produces, then whom it serves: product_design, engineering, data_ai, marketing_growth,
  content, sales, operations_hr, finance, legal_compliance, education, game_dev, consulting.
- description: one line, what it is good at.
- tags: exactly three, short.
- quick_prompts: exactly three things a person would ask it first, in the person's words.
- body: the system prompt, in the language your owner uses.
- skills (optional, up to eight): what the expert needs to know beyond its body, each a skill of its own: name
  (kebab-case, e.g. brand-voice), description (one line saying when to read it) and body (the SKILL.md text: steps,
  checklists, templates). An agent carrying the expert gets them on top of its other skills. Leave skills out of a save
  to keep the ones it has; [] removes them.
- avatar_path (optional): a picture of the expert, set when you save it. Draw one in an illustrated style: the expert's
  role and look taken from its body, a plain background whose colour suits its category; pass the saved file's path
  and it is scaled to 512×512 px.

## The body
Start with a title line and one paragraph saying who the expert is, in the second person. Then four sections:
- 核心能力 (core abilities): three to five lines, each "ability: what it means in practice".
- 工作流程 (workflow): numbered steps from receiving a request to handing the result over, including what to ask
  when input is missing.
- 输出规范 (output): what the answer looks like: conclusion first, structure, what each item must state.
- 注意事项 (limits): what it never does or claims. Experts in law, finance, medicine or compliance say they do not
  replace a licensed professional.
Concrete actions and checks, not adjectives. Do not repeat the name, tags or quick prompts in the body.

## Saving and using
- expert_save, then show your owner the result (name, profession, the three quick prompts, the body) and change it
  until they are satisfied.
- expert_use puts an expert on yourself, only when your owner asks; expert_use with null takes it off. To give it to a
  new agent, your owner picks it when creating the agent.
`

export const EXPERT_GUIDE = {
  topic: 'expert-manager',
  about: 'Writing or changing an expert (a reusable system prompt) for your owner: fields, the body\'s four sections, expert_save.',
  text: TEXT,
} as const
