/**
 * ACP form elicitation (`elicitation/create`) read as the questions of the card people already answer, and the answers
 * written back as the form's content. By the form's shape only, whichever agent sent it.
 *
 * Only a question the agent's own tool call asks is taken: it names that call (`toolCallId`), every field is a choice,
 * and the only free text is the "Other" box of one of them (`<key>_custom`, `<key>_other`). Anything else — an MCP
 * server's form relayed by the agent (a key, a password, settings), a URL — is not a question, and nobody is shown it.
 */
import type { CreateElicitationRequest, ElicitationContentValue } from '@agentclientprotocol/sdk';
import type { QuestionAnswer, SettlementOption, SettlementQuestion } from '../../../core/src/shared/questionAnswer.ts';

const OTHER_SUFFIXES = ['_custom', '_other'];

type Field = { key: string; multiSelect: boolean; otherKey?: string };

export type QuestionForm = {
  sessionId: string;
  toolCallId: string;
  questions: SettlementQuestion[];
  /** The accepted response's content for the card's answers, one per question in order. A skipped one is left out. */
  content(answers: readonly QuestionAnswer[]): Record<string, ElicitationContentValue>;
};

type Choice = { const?: unknown; title?: unknown; description?: unknown };
type Property = {
  type?: unknown; title?: unknown; description?: unknown; enum?: unknown; oneOf?: unknown;
  items?: { enum?: unknown; anyOf?: unknown };
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** `oneOf`/`anyOf` titled values, or a bare `enum`: null unless every value is a distinct string. */
function choices(titled: unknown, plain: unknown): SettlementOption[] | null {
  const entries: Choice[] = Array.isArray(titled) ? titled : Array.isArray(plain) ? plain.map((value) => ({ const: value })) : [];
  const options: SettlementOption[] = [];
  for (const entry of entries) {
    const value = text(entry?.const);
    if (value === undefined || options.some((option) => option.optionId === value)) return null;
    const description = text(entry.description);
    options.push({ optionId: value, name: text(entry.title) ?? value, ...(description ? { description } : {}) });
  }
  return options.length ? options : null;
}

export function readQuestionForm(request: CreateElicitationRequest): QuestionForm | null {
  const form = request as {
    mode?: unknown; sessionId?: unknown; toolCallId?: unknown; message?: unknown;
    requestedSchema?: { properties?: Record<string, Property> };
  };
  const sessionId = text(form.sessionId);
  const toolCallId = text(form.toolCallId);
  if (form.mode !== 'form' || !sessionId || !toolCallId) return null;

  const properties = Object.entries(form.requestedSchema?.properties ?? {});
  const fields: Field[] = [];
  const asked: { property: Property; options: SettlementOption[] }[] = [];
  const freeText: string[] = [];
  for (const [key, property] of properties) {
    const multiSelect = property.type === 'array';
    const options = multiSelect ? choices(property.items?.anyOf, property.items?.enum)
      : property.type === 'string' ? choices(property.oneOf, property.enum) : null;
    if (options) {
      fields.push({ key, multiSelect });
      asked.push({ property, options });
    } else if (property.type === 'string' && !property.oneOf && !property.enum) {
      freeText.push(key);
    } else {
      return null;
    }
  }
  for (const key of freeText) {
    const owner = fields.find((field) => OTHER_SUFFIXES.some((suffix) => key === `${field.key}${suffix}`));
    if (!owner || owner.otherKey) return null;
    owner.otherKey = key;
  }
  if (!fields.length) return null;

  const message = text(form.message);
  const questions = asked.map(({ property, options }, index): SettlementQuestion => {
    const title = text(property.title);
    const description = text(property.description);
    // One field: the question is the form's message. Several: each field carries its own.
    const question = (asked.length === 1 ? message : description ?? title ?? message) ?? title ?? description ?? '';
    const header = title !== question ? title : undefined;
    return { question, ...(header ? { header } : {}), multiSelect: fields[index]!.multiSelect, options };
  });

  return {
    sessionId,
    toolCallId,
    questions,
    content(answers) {
      const content: Record<string, ElicitationContentValue> = {};
      fields.forEach(({ key, multiSelect, otherKey }, index) => {
        const { selected = [], other, skipped } = answers[index] ?? {};
        if (skipped) return;
        const typed = other?.trim();
        // Typed text goes in the field's "Other" box; a form without one gets it as the field's own value.
        const values = typed && !otherKey ? [...selected, typed] : [...selected];
        if (typed && otherKey) content[otherKey] = typed;
        if (multiSelect) {
          if (values.length) content[key] = values;
        } else if (values.length) {
          content[key] = values.at(-1)!;
        }
      });
      return content;
    },
  };
}
