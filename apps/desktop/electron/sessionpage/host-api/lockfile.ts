// Only an edition (through edition-api/main) imports this facade because loading the lockfile wrapper removes fault-signal listeners.
export { lockLocalFile } from '../../session/main/lib/proper-lockfile'
