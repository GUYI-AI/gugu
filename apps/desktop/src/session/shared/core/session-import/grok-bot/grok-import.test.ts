// Copied from OpenMausBot (https://github.com/milind-soni/OpenMausBot, Apache-2.0), shared/grok-import.test.ts at
// c92fe04905bc91ab85f3ff93358b9b59d2ce1304. Modified for Gugu: the cases for the removed package plan and export re-writer are removed, the old-export case checks the parsed Bot instead of its plan, and the BOM character is written as an escape. See THIRD_PARTY_NOTICES.md.
//
import { describe, expect, it } from "vitest";

import { GROK_EXPORT_FORMAT, GROK_EXPORT_PROMPT, GrokImportError, mergeGrokBots, parseGrokExport, type GrokBot } from "./grok-import";

const TOKEN = "sk-abcdefghijklmnopqrstuvwx";
/** The shape a real Bot wrote: role, memories, facts, skills, a live and a paused routine, event routines, apps. */
const BOT = {
  name: "Account Health", title: "Customer success",
  instructions: "Own the weekly account-health review. Never contact a customer without approval.",
  memories: ["Churn signal: three weeks without a login", `Token ${TOKEN} is old`, "churn signal:  three WEEKS without a login"],
  user_facts: ["Works in America/New_York", "Churn signal: three weeks without a login"],
  skills: [
    { name: "Weekly account health", description: "Score accounts each week", instructions: "1. Pull usage.\n2. Flag churn.\n3. Post a watch list." },
    { name: "Empty one", description: "", instructions: "" },
  ],
  routines: [
    { name: "Morning watch list", instruction: "Run the Weekly account health skill.", trigger: "schedule", schedule_cron: "0 8 * * 1-5", schedule_text: "Every weekday at 8:00 AM", timezone: "America/New_York", paused: false, skills: ["Weekly account health"] },
    { name: "Monday check", instruction: "Check Monday things.", trigger: "schedule", schedule_cron: "49 8 * * 1", schedule_text: "Mondays", timezone: "America/Los_Angeles", paused: true },
    { name: "Escalations", instruction: `Reproduce the ticket. Key ${TOKEN}.`, trigger: "slack", trigger_details: "#customer-escalations, phrase 'needs repro'" },
    { name: "Order hook", instruction: "File the order.", trigger: "webhook", trigger_details: "from the shop" },
  ],
  apps: [
    { name: "Linear", mcp_url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer real-secret-value" } },
    { name: "Gmail", mcp_url: "" },
  ],
};
const EXPORT = { format: GROK_EXPORT_FORMAT, version: 1, bots: [BOT] };
const FILE = JSON.stringify(EXPORT, null, 2);
const refused = (input: unknown) => {
  try {
    parseGrokExport(typeof input === "string" ? input : JSON.stringify(input));
  } catch (cause) {
    return cause as GrokImportError;
  }
  throw new Error("not refused");
};

describe("reading what a Bot wrote", () => {
  it("reads the file, a fenced reply and chat text around it, the same", () => {
    const fenced = `Here is my export:\n\n\`\`\`json\n${FILE}\n\`\`\`\n\nI left nothing out.`;
    const chatty = `Sure {thing}! ${FILE} Let me know, "ok"?`;
    for (const text of [FILE, fenced, chatty, `\uFEFF${FILE}`]) {
      const bots = parseGrokExport(text);
      expect(bots.map((bot) => bot.name)).toEqual(["Account Health"]);
      expect(bots[0]!.routines).toHaveLength(4);
    }
  });

  it("joins an export split over two blocks and imports an exact repeat once", () => {
    const part = (extra: object) => JSON.stringify({ format: GROK_EXPORT_FORMAT, version: 1, bots: [{ name: "Desk", ...extra }] });
    const routine = { name: "Reminder", instruction: "Say it.", schedule_cron: "0 9 * * *" };
    const reply = `\`\`\`json\n${part({ instructions: "Run the desk.", routines: [routine] })}\n\`\`\`\nmore:\n\`\`\`json\n${part({ routines: [routine, { ...routine, instruction: "Say another." }] })}\n\`\`\``;
    const [bot] = parseGrokExport(reply);
    expect(bot!.instructions).toBe("Run the desk.");
    expect(bot!.routines.map((item) => item.instruction)).toEqual(["Say it.", "Say another."]);
  });

  it("keeps two Bots apart and reads an instruction with a fence-like run and braces in it", () => {
    const text = JSON.stringify({ format: GROK_EXPORT_FORMAT, bots: [{ name: "A", instructions: "Use ```code``` and {braces}." }, { name: "B", instructions: "b" }] });
    const bots = parseGrokExport(`Done.\n${text}`);
    expect(bots.map((bot) => bot.name)).toEqual(["A", "B"]);
    expect(bots[0]!.instructions).toContain("{braces}");
  });

  it("repairs curly quotes and trailing commas, without touching a comma in a string", () => {
    const text = `{ “format”: “${GROK_EXPORT_FORMAT}”, “bots”: [ { “name”: “Desk”, “instructions”: “One, two,”, }, ], }`;
    expect(parseGrokExport(text)[0]!.instructions).toBe("One, two,");
  });

  it("ignores an example list in a reply, and says plainly when nothing or half of it came", () => {
    expect(refused('Example: ```json\n{"routines":[{"name":"x"}]}\n```').code).toBe("notExport");
    expect(refused("thanks, done!").code).toBe("notExport");
    expect(refused(FILE.slice(0, 300)).code).toBe("cutOff");
    expect(refused({ format: GROK_EXPORT_FORMAT, version: 2, bots: [{ name: "x" }] }).code).toBe("newerVersion");
  });

  it("reads a bare Bot file, and the earlier openmaus.grok/1 export", () => {
    expect(parseGrokExport(JSON.stringify({ name: "Bare", instructions: "x" }))[0]!.name).toBe("Bare");
    const old = {
      format: "openmaus.grok/1", source: "Grok Bot", name: "Old", description: "Does things.", instructions: "Be old.",
      skills: [{ name: "s", description: "d", body: "the body" }],
      routines: [{ name: "r", schedule: "0 9 * * 1-5", cron: "", timeZone: "Asia/Tokyo", prompt: "Go." }],
      plugins: ["Slack"], memories: ["a"],
    };
    const [bot] = parseGrokExport(`\`\`\`json\n${JSON.stringify(old)}\n\`\`\``);
    expect(bot).toMatchObject({ name: "Old", instructions: "Be old.", memories: ["a"] });
    expect(bot!.skills.map((skill) => skill.instructions)).toEqual(["the body"]);
    expect(bot!.routines.map((routine) => routine.when)).toEqual(["0 9 * * 1-5"]);
    expect(bot!.apps.map((app) => app.name)).toEqual(["Slack"]);
  });

  it("asks the Bot for no secrets and names the file per Bot", () => {
    expect(GROK_EXPORT_PROMPT).toContain(GROK_EXPORT_FORMAT);
    expect(GROK_EXPORT_PROMPT).toContain("grok-bot-export-<your name>.json");
    expect(GROK_EXPORT_PROMPT).toMatch(/Never include passwords, API keys, tokens/);
  });
});

describe("what an export may never bring", () => {
  it("refuses an export with credential-looking keys, whole, whatever the casing or depth", () => {
    for (const key of ["api_key", "apiKey", "accessToken", "client_secret", "password", "Authorization", "cookie", "private-key"]) {
      const error = refused({ format: GROK_EXPORT_FORMAT, bots: [{ name: "x", skills: [{ name: "s", instructions: "i", [key]: "v" }] }] });
      expect(error.code, key).toBe("credentials");
      expect(error.keys[0], key).toContain(key);
    }
    expect(refused(`Here:\n\`\`\`json\n${JSON.stringify({ format: GROK_EXPORT_FORMAT, api_key: "x", bots: [{ name: "x" }] })}\n\`\`\``).code).toBe("credentials");
    expect(refused({ format: GROK_EXPORT_FORMAT, bots: [{ name: "x", apps: [{ name: "a", api_key: "v" }] }] }).code).toBe("credentials");
  });

});

describe("what comes over", () => {
  it("merges the same Bot across files by name, whatever the case", () => {
    const bot = (name: string, memories: string[]): GrokBot => ({ name, title: "", description: "", instructions: "", memories, userFacts: [], skills: [], routines: [], apps: [] });
    expect(mergeGrokBots([bot("Desk", ["a"]), bot("desk", ["a", "b"]), bot("Other", [])]).map((item) => [item.name, item.memories])).toEqual([["Desk", ["a", "b"]], ["Other", []]]);
  });
});
