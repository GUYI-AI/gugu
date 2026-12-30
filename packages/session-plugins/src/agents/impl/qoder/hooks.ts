import { buildClaudeShapedHookConfig } from '../../helpers/claude-shaped-hook-events';

const QODER_SETTINGS_PATH = '.qoder/settings.local.json';

export const buildQoderHookConfig = () => buildClaudeShapedHookConfig(QODER_SETTINGS_PATH, 'Qoder CLI');
