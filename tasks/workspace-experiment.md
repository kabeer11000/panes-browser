# Panes Workspace (experiment, not on main)

Angle: Panes as the place a team works, as Dia is angled around the browser. Accounts, the space chat as the team's
main chat (Slack-like), and Jira / Google Workspace brought into the board. Built on its own branch so main can take
pieces over one at a time.

## Ground rules

- Separate branch (`exp/workspace`) in its own worktree on a drive with room (both C: and E: are nearly full; a
  worktree on C: lets `bun install` hardlink from Bun's cache, which is also on C:).
- Everything new lives behind seams main already has, so a piece can move to main as one commit:
  - accounts: a new `src/main/account/` module and `src/shared/account/` types; nothing else depends on it being there;
  - chat: extend the existing shared-space chat (`src/shared/share/chat.ts`, `src/main/share.ts`, `SpaceChat.tsx`)
    with new message kinds, never fork it;
  - integrations: one module per service under `src/main/integrations/<service>.ts`, each a provider behind one
    interface (sign in, list items, open item, item to board card).
- No cloud project is created on anyone's behalf. Firebase / Google Cloud OAuth clients and an Atlassian app need the
  owner's account: the code reads their ids from config, and runs against local emulators until they exist.

## Phases

1. **Accounts (foundation).**
   - Sign in with Google: OAuth 2.0 PKCE through the system browser and a loopback redirect, the way the AI sign-ins
     already work (`src/main/ai/signin.ts`).
   - Identity = verified email + display name + avatar.
   - Spaces get members by account, not only by invite link; the relay (`share/server`) checks ID tokens. With
     Firebase Auth: verify Firebase ID tokens on the relay; with no backend yet: the Firebase Auth emulator.
   - Settings: an Account section (signed in as, sign out, devices).
2. **Team chat (the space chat as the main chat).**
   - Channels inside a space, direct messages, threads, mentions with notifications (the existing attention system),
     reactions, edit/delete (building on the owner moderation now landing on main), unread counts in the sidebar,
     search.
   - Message history kept on the relay (encrypted at rest), paged, so a new device catches up.
   - Presence from the existing space presence.
3. **Jira.**
   - Atlassian OAuth 2.0 (3LO). Issues assigned to me / in a board as board cards (title, status, assignee);
     open in a tab; change status from the card's menu.
   - Paste an issue link into chat: an unfurled card.
   - A space can link a Jira project: new issues post to a channel.
4. **Google Workspace.**
   - Calendar: today's meetings on the board, join link one click away.
   - Drive/Docs: recent files as cards, link unfurls in chat.
   - Gmail: unread count only, no mail client.
5. **Polish and the product angle.**
   - A "Workspace" home: today (meetings, assigned issues, unread threads).
   - The AI already in Panes answers over the team's chat and linked items (local first, the person's own cloud key
     otherwise).
   - Onboarding that sets a team up in under a minute.

## What main can adopt early

Owner moderation and edits in space chat (in progress on main now), channels inside a space, link unfurl cards in
chat, and the integration provider interface with one read-only provider (Jira issues as cards).

## Risks

- OAuth verification for Google scopes beyond sign-in (Calendar/Drive are restricted scopes: a security review before
  public use).
- Relay costs once history is kept server-side; end-to-end encryption makes search harder.
- Scope: Slack is a big product. Phase 2 must stay small: channels, DMs, threads, mentions, unread. Nothing more
  until it is used daily.

## Open decisions for the owner

- Backend: Firebase (Auth + Firestore) or extend the existing relay with accounts and storage (cheaper, one system).
  Recommendation: extend the relay, use Firebase Auth only for sign-in tokens.
- Who owns the Google Cloud / Atlassian app registrations.
