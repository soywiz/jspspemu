# PSP network configuration dialog

## Change

- The four `sceUtilityNetconf` imports now run the utility dialog lifecycle. Ad Hoc operations use the existing control module to create, connect to, or discover and join a group. Infrastructure operations use the existing APCTL path and finish after it obtains an IP address. Status mode queries the current connection.
- The dialog uses the configured PSP profile and records a successful connection as the latest profile. Connection errors and the reference's connection deadline are written to the guest result. The emulator's existing network configuration supplies the profiles. The firmware's profile picker and hotspot screens remain unverified.

## Verification

- The guest regressions first failed when the previous entrypoint returned the generic utility error. Both CPU backends now reach an Ad Hoc group, discover and join an advertised group, process a lease through the real APCTL parser, query the connection, and close the dialog. The tests use an in-process relay and check that the dialog waits for connection milestones.
- Build, 840 Node tests, and 12 local server tests passed. Six PSP dialog and networking fixtures passed on the JIT, including a paired Ad Hoc case. Three passed on the interpreter. The pinned inventory still reports 674 unresolved candidates because all four imports already had placeholder registrations.

## Execution metadata

- Date: 2026-12-28
- Provider: OpenAI
- Exact model: `gpt-6.2-sol`
