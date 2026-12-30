# Abrupt native host recovery regression

This synthetic process test uses the actual Pi/JavaScriptCore scheduler and APFS
journals. It makes no real cloud, model or EventKit requests.

`node scripts/test/ios.mts` builds and runs it. The program starts a second copy of
itself with `--prepare`. That child writes `ready.json` only after a one-use approval,
native `beginMutation`, and one durable synthetic external effect; the executor
deliberately withholds its completion receipt. The parent then sends SIGKILL to that
child only and reopens the same private root itself, having touched none of it.

The reopened process must report the original input as interrupted and the write
as `execution_unknown`, expose its history and uncertainty to explicit
continuation, and execute zero model calls or writes. The independent effect
file must still contain exactly the first effect. A graceful `stop()` is never
used to prepare the crash, so the test cannot mistake cancellation for abrupt
process recovery. This is a native component process test; real iOS force-quit
and network recovery remain part of full-package acceptance.
