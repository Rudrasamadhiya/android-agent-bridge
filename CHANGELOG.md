# Changelog

## 1.0.0

- **First stable release.** Tool names, arguments and CLI commands are now stable and follow semantic versioning.
- Every MCP tool has a title and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients know which tools only read the phone and which can change it.
- Tool descriptions now say what each tool returns, its side effects, permissions it needs, and when to use it instead of a similar tool; every argument is documented with its default and range.
- CI runs the tests on Linux, macOS and Windows with Node 20, 22 and 24.

## 0.1.4

- `usb` waits a few seconds for a phone that adb has only just started to see, and tells you to tap "Allow" when the phone asks.
- Clearer message when no phone is found over USB, pointing to `wifi` for cable-free setup.

## 0.1.3

- New `wifi` command: install and pair over Wi-Fi with Android 11+ wireless debugging, no cable.
- `usb` and `wifi` download Google's adb tool by themselves when the computer doesn't have it.
