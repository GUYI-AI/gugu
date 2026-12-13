// A folder rule's refusal as an App reads it: the database's JSON details become `detail` (bridge-protocol `ErrorDetail`),
// whichever way the refusal came (a workspace_*_as door's hint, or attachments/*'s code).
import { describe, expect, it } from 'vitest';
import { folderRuleDetail } from './app-files-core';

describe('folderRuleDetail', () => {
  it('says which statement refused a write, without what is not text or a number', () => {
    expect(folderRuleDetail('workspace_rule_denied',
      '{"op":"delete","path":"/contracts/a.pdf","match":"/contracts/**","line":4,"rule":"deny delete","message":null}'))
      .toEqual({ reason: 'folder-rule', op: 'delete', path: '/contracts/a.pdf', match: '/contracts/**', line: 4, rule: 'deny delete' });
  });

  it('says where rules that were to be saved do not parse', () => {
    expect(folderRuleDetail('workspace_rules_syntax', '{"line":2,"column":3,"message":"expected a statement"}'))
      .toEqual({ reason: 'rules-syntax', line: 2, column: 3, message: 'expected a statement' });
  });

  it('keeps the reason when a backend said no details, and says nothing for any other refusal', () => {
    expect(folderRuleDetail('workspace_rule_denied', null)).toEqual({ reason: 'folder-rule' });
    expect(folderRuleDetail('workspace_rule_denied', 'not json')).toEqual({ reason: 'folder-rule' });
    // A statement can not name its own reason.
    expect(folderRuleDetail('workspace_rule_denied', '{"reason":"other","line":1}')).toEqual({ reason: 'folder-rule', line: 1 });
    expect(folderRuleDetail('workspace_name_taken', '{"line":1}')).toBeUndefined();
    expect(folderRuleDetail(undefined, undefined)).toBeUndefined();
  });
});
