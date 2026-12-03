# panes-apple-ai

Apple's on-device model (the Foundation Models framework, macOS 26+, Apple silicon, Apple Intelligence on) behind a
minimal OpenAI-compatible `/v1/chat/completions` on 127.0.0.1. Panes downloads it on demand into
`<userData>/ai/apple/` (pinned by sha256, `APPLE_HELPER` in `src/shared/ai/apple.ts`) and uses it for the short
local tasks (tab titles, file names, group names); its own llama.cpp model is the fallback per request.
Embeddings and the chat panel (which needs tool calling) stay on Panes' own model.

Build on a Mac with Xcode 26+: `./build.sh`, or run the `apple-ai` workflow (manual only).

## Status: UNVERIFIED

Written on Windows without a Swift compiler or a Mac. Nothing here has been compiled or run. Until
`APPLE_HELPER.sha256` is filled in, Panes never downloads the helper and behaves exactly as before.

## Checklist for a person on a Mac

Build and the helper alone:

- [ ] `./build.sh` compiles with no errors on Xcode 26. Likely spots if not: the `GenerationOptions(sampling:temperature:maximumResponseTokens:)` initializer, `LanguageModelSession(instructions:)`, `streamResponse` elements having `.content`, `NWListener` with `requiredLocalEndpoint`.
- [ ] `dist/panes-apple-ai-v1 --check` prints `{"available":true}` on a Mac with Apple Intelligence on, and `{"available":false,"reason":"appleIntelligenceNotEnabled"}` with it off (the reason names must match what `AiSection.tsx` looks for).
- [ ] On an Intel Mac or macOS 15 it fails to start (Panes treats that as unavailable).
- [ ] `PANES_AI_KEY=$(openssl rand -hex 32) dist/panes-apple-ai-v1 --port 8711` then:
  - [ ] `curl localhost:8711/health` gives 200;
  - [ ] `curl -H "Authorization: Bearer <key>" -d '{"messages":[{"role":"user","content":"Say hi"}]}' localhost:8711/v1/chat/completions` gives a chat.completion;
  - [ ] the same with `"stream":true` gives `data:` chunks then `data: [DONE]`, with no repeated or missing text;
  - [ ] a wrong key gives 401; a body with `"tools":[...]` gives 400;
  - [ ] `lsof -iTCP:8711` shows it bound to 127.0.0.1 only;
  - [ ] closing its stdin (Ctrl-D) makes it exit.

In Panes (after putting the sha256 and size from `build.sh` into `APPLE_HELPER`, and uploading the file):

- [ ] Settings > AI, "This computer": the "Apple Intelligence (on-device)" row shows, on by default, and says it is in use.
- [ ] With Panes' own model not downloaded, new tabs still get AI titles (Apple's model alone).
- [ ] Kill the helper process while titles are coming in: the next titles come from Panes' own model (`[ai] title (apple)` in the log once), and Apple is tried again after 5 minutes.
- [ ] Switch the row off: titles come from Panes' own model only, and the helper process exits within the idle time.
- [ ] Private and Tor tabs get no AI titles (unchanged policy).
- [ ] Remove AI data deletes `ai/apple/` too.
- [ ] Never shown and never downloaded on Windows or Linux (check the network log).
- [ ] Gatekeeper: the downloaded helper runs without a prompt (it is written by Panes, so it has no quarantine flag; ad hoc signed).
