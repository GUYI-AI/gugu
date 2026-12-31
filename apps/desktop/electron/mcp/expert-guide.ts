// guide_read expert-manager —— 怎么替主人写一个专家。专家存在 identity.experts(expert_save),这里只教写法。

const TEXT = `# Writing an expert for your owner

An expert is a reusable system prompt plus what a person picks it by. The ones you save with expert_save are your
owner's own: only your owner and their agents see them, and nothing is published. The market's (id market:<id>) are
everyone's to install; one your owner installed stays at that version until they update it.

## Before writing
- Ask your owner two things when they have not said: what the expert mainly produces (a review, a contract markup, a
  weekly report…) and who it serves. Those decide the profession and the category.
- expert_list first: if a market expert already does this, offer it instead of writing a new one.
- To change one of your owner's experts, expert_get it, change what was asked, and expert_save it whole with its id. One
  installed from the market is your owner's own from then on and gets no more updates: say so before you save it.
- To make a version of a market expert, expert_get it and save the result as a new one.

## Fields
- name: what people call it, up to 40 characters, e.g. 合同审查顾问.
- profession: a job title that names the business it serves (交付总监, not 助手).
- category: by what it mainly produces, then whom it serves: product_design, engineering, data_ai, marketing_growth,
  content, sales, operations_hr, finance, legal_compliance, education, game_dev, consulting.
- description: one line, what it is good at.
- tags: exactly three, short.
- quick_prompts: exactly three things a person would ask it first, in the person's words.
- body: the system prompt, in the language your owner uses.

## The body
Start with a title line and one paragraph saying who the expert is, in the second person. Then four sections:
- 核心能力 (core abilities): three to five lines, each "ability: what it means in practice".
- 工作流程 (workflow): numbered steps from receiving a request to handing the result over, including what to ask
  when input is missing.
- 输出规范 (output): what the answer looks like: conclusion first, structure, what each item must state.
- 注意事项 (limits): what it never does or claims. Experts in law, finance, medicine or compliance say they do not
  replace a licensed professional.
Concrete actions and checks, not adjectives. Do not repeat the name, tags or quick prompts in the body.

## Face (optional)
Give the expert a face when you save it: draw one with generate_image in an illustrated style (its role and look taken
from the body, a plain background whose colour suits its category) and pass the saved file as avatar_path; it is scaled
to 256×256 px. Without one, the expert keeps a drawn default.

## Skills (optional)
Give an expert a skill only for know-how it needs now and then, not every turn (a checklist, a format spec, a long
procedure); what it always needs belongs in the body. Each skill is a kebab-case name, a one-line description of when
to use it, and its SKILL.md text. They reach an agent wearing the expert at the start of its sessions. expert_save
without skills keeps them; skills: [] removes them. A market skill may also have a source (where its scripts and
reference files are): pass it on as expert_get gave it when you copy that skill into a new expert.

## Saving and using
- expert_save, then show your owner the result (name, profession, the three quick prompts, the body) and change it
  until they are satisfied.
- expert_use puts an expert on yourself, only when your owner asks; expert_use with null takes it off. To give it to a
  new agent, your owner picks it when creating the agent.

## Putting an expert on the market
Only when your owner asks. The market is the public repository https://github.com/GUYI-AI/gugu-apps: an expert is a
folder experts/<id>/ there, added by a pull request that a maintainer reviews. After the merge anyone can read and
install it, and a published version stays readable.
1. expert_get the expert, and each of its skills with skill. Ask your owner for the author name to show and an id
   (lower-case letters, digits and hyphens, e.g. contract-reviewer; not one already in experts/).
2. Clean what becomes public: no names of people, customers, companies or internal systems, no addresses, keys, file
   paths or links that need a sign-in. Text or pictures taken from someone else need a license that allows it.
3. Write the folder as "Submit an expert" in the repository's README says: expert.json, EXPERT.md (the body), one
   picture named avatar (avatar.webp, .png or .jpg), skills/<name>/SKILL.md (scripts and reference files stay in your
   public repository: skills/<name>/source.json pins them). The market asks for a summary too: one or
   two sentences on what a person gets from it.
4. Show your owner every file and the picture, and say it will be public. Go on only after they agree.
5. With gh signed in to your owner's GitHub account: fork the repository, commit the folder on a new branch, run npm ci
   and node scripts/verify.mjs --base origin/main, then open the pull request. Without gh, ask your owner to sign in
   (gh auth login) or to open it themselves from the folder you wrote. Give your owner the pull request's link.
An update is the same folder with a higher version in expert.json and whats-new.md saying what changed.
`

export const EXPERT_GUIDE = {
  topic: 'expert-manager',
  about: 'Writing or changing an expert (a reusable system prompt) for your owner: fields, the body\'s four sections, expert_save, putting it on the market.',
  text: TEXT,
} as const
