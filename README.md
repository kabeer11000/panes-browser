Panes
=====

Panes is a desktop web browser for Windows and macOS, built on Electron.

Features

  - Spaces: separate browsing profiles, each with its own tabs, theme and session.
  - Split view: several pages side by side in one window.
  - Canvas: an optional board where tabs, notes and drawings sit together.
  - Built-in ad and tracker blocking.
  - Private and Tor tabs.
  - Shared spaces: browse together with others, end-to-end encrypted.
  - Small updates: a release on the same Electron version downloads only what changed.


Download

  Windows installer:
  https://github.com/kabeer11000/panes-browser/releases/latest/download/Panes-setup.exe

  All releases:
  https://github.com/kabeer11000/panes-browser/releases


Building from source

  Requires Bun (https://bun.sh).

    bun install        install dependencies (also fetches Electron)
    bun run dev        run in development mode
    bun run typecheck  check types
    bun run lint       lint
    bun test           run the unit tests
    bun run build      production build
    bun run build:win  Windows installer (electron-builder)


Project layout

  src/main       main process
  src/preload    preload scripts, one per window kind
  src/renderer   user interface (React)
  src/shared     logic shared by all layers; the unit tests live here
  share          shared-spaces relay server and web board
  scripts        release and performance tools
  website        project website


Releases

  Releases are published with the "windows" workflow on GitHub Actions:

    gh workflow run windows.yml

  It bumps the version, builds, and publishes the update. See scripts/release.ts.


Copyright (c) Kabeers Network. All rights reserved.
