// The desktop window's entry. The main process is shared with the server entry (server-entry.ts loads ./main after it
// declares each account process's device kind), so what is only the window's is declared here.
import './desktop-device-kind'
import './main'
