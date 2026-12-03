// Only team-issue-intents.ts imports this facade because loading the lockfile wrapper removes fault-signal listeners.
export { default as lockfile } from '../../session/main/lib/proper-lockfile'
