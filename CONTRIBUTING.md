# Contributing to Agent Bridge

Thanks for helping! Bug reports, docs fixes, new tools and Android improvements are all welcome.

## How changes get in

`main` is protected: every change, including the maintainer's, goes through a pull request.

1. **Find or open an issue (recommended).** Look for [`good first issue`](https://github.com/Rudrasamadhiya/android-agent-bridge/labels/good%20first%20issue) and [`help wanted`](https://github.com/Rudrasamadhiya/android-agent-bridge/labels/help%20wanted). Comment that you're taking it so nobody duplicates work. Small fixes (typos, docs) can skip the issue.
2. **Fork and branch.** Name the branch after the change, e.g. `fix/tap-offset` or `feat/new-tool`.
3. **Open a pull request** against `main`. The template asks for a linked issue (`Closes #123`); it's optional but helps track progress.
4. **CI must pass** on Linux, macOS and Windows, and review comments must be resolved.
5. **Squash merge.** The maintainer merges; your commits become one commit with you as the author.

Dependency updates come from Dependabot and follow the same rules.

## Setup

```bash
git clone https://github.com/Rudrasamadhiya/android-agent-bridge
cd android-agent-bridge
npm install
npm test
```

The tests start the real bridge with a fake phone over WebSocket, so you don't need a device to run them.

## Layout

| Path | What |
|---|---|
| `server/` | Runs on the computer: MCP server (`mcp.mjs`), CLI (`cli.mjs`), phone hub and pairing (`hub.mjs`, `bridge.mjs`), adb helper, file transfer |
| `android/` | The Android app (Kotlin): accessibility service, on-device OCR, file transfer |
| `skill/SKILL.md` | Agent instructions copied into projects by `init` |
| `website/` | The Next.js site; `npm run build` there publishes it to `docs/` (GitHub Pages) |
| `test/` | Node tests for the bridge, CLI and MCP tools |

## Building the app

```bash
cd android && ./gradlew assembleRelease   # JDK 17 + Android SDK
```

Copy `android/app/build/outputs/apk/release/app-release.apk` to `apk/agent-bridge.apk` to test it with `npx android-agent-bridge usb`.

## Guidelines

- Keep tool output short: every token we return is paid for by the agent.
- Every MCP tool needs a title, annotations (`readOnlyHint`, `destructiveHint`, ...) and a description that says what it returns and when to use it instead of a similar tool.
- Add a test in `test/bridge.test.mjs` for new behaviour.
- Never add anything that types passwords or card numbers, or acts without the user's knowledge.

## Releasing (maintainer)

1. Bump `version` in `package.json` and `website/lib/site.ts`, add a `CHANGELOG.md` entry, open a PR.
2. After merge: `npm publish`, then create a GitHub release `v<version>` with `apk/agent-bridge.apk` attached (the website's download link points at the latest release).
