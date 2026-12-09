# Changelog

## Unreleased

- New `--version` / `-v` CLI flag prints the installed version (#16, thanks @NginxL).
- The agent skill (`skill/SKILL.md`) now covers `phone_wake`, `phone_stop_app`, file transfer (`phone_send_files`, `phone_received_files`) and granting permissions with `phone_permissions`.

## 1.0.1

- Clearer tool descriptions where Glama's quality review found gaps: `phone_open_link`, `phone_web_search`, `phone_dial` and `phone_settings` no longer mention an `after` argument they don't take; `phone_volume`, `phone_brightness`, `phone_apps`, `phone_send_files` and `phone_received_files` now point to the right sibling tool.
- No behaviour changes.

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
