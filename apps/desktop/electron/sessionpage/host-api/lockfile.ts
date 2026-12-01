// Used by team-issue-intents.ts: the only way root reaches the session backend for file locks (apart from main-utilities.ts: importing it removes fault-signal listeners, so it must load only where it did).
export { default as lockfile } from '../../session/main/lib/proper-lockfile'
