/** Every built-in tool name of Kimi Code 2.11.0, and every MCP tool: its disabled list takes no wildcard for built-ins. */
export const KIMI_ALL_TOOLS = `
Agent AgentSwarm AskUserQuestion Bash CreateGoal CronCreate CronDelete CronList Edit EnterPlanMode
ExitPlanMode FetchURL GetGoal Glob Grep Read ReadMediaFile SetGoalBudget Skill TaskList TaskOutput
TaskStop TodoList UpdateGoal WaitFor WebSearch Write TowerComplete TowerExec TowerFinding TowerInit
TowerMerge TowerMission TowerPlan TowerRebase TowerReview TowerSend TowerSpawn TowerTeardown mcp__*
`.trim().split(/\s+/);
