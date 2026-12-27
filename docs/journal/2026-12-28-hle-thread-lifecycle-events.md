# Thread lifecycle event handlers

## Change

- The PSP thread manager now registers, describes and releases lifecycle event handlers under the firmware NIDs. It supports a specific thread, the current thread's exit, and the user, kernel or all-thread filters with the appropriate privilege checks.
- Successful thread creation, first execution after start, exit and deletion invoke matching guest handlers with the event, affected UID, shared argument and registered global pointer. The start callback runs on the thread being started. A nonzero callback result deactivates the registration, following Jpcsp's behavior.
- Ordinary virtual scheduler dispatch is held during the synchronous hook. No hardware trace for a handler that tries to wait was present in the fixture catalog.

## Verification

- Both MIPS guest test cases failed on the missing registration import before the change. They pass on the JavaScript JIT and interpreter and cover the four lifecycle events, ordering around the thread's first instruction, privilege and mask errors, status output and one-shot handler behavior.
- Build, 819 Node tests, 12 server tests, five PSP thread fixtures on the JIT and three PSP fixtures on the interpreter passed. The pinned audit reports 694 unresolved candidates, down four from the previous checkpoint.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
