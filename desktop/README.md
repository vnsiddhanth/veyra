# Veyra for desktop

The built website in an Electron window, for Windows, macOS and Linux. Electron brings its own Chromium, so all
three get the engine Veyra supports best.

```
npm ci && npm run build      # in the repository root: builds the website
cd desktop && npm ci
npm start                    # run it
npm run dist                 # make the installer for this system in desktop/release
```

- `main.mjs`: windows, menu, permissions. The page is sandboxed and gets no Node.js access; web links open in the browser.
- `site-files.mjs`: serves the site from inside the app at `veyra://app`, with the response headers in `public/_headers`.
  Projects are stored under that address, so **never change it**.
- `test/app.test.mjs <executable>`: drives a packaged app through import, edit, export and restart.

Windows Smart App Control blocks unsigned apps, including Electron itself. On such a PC, use the CI builds to test.

## Releasing

1. Set `version` in `desktop/package.json` and commit.
2. Push the tag `desktop-v<version>`. `.github/workflows/desktop.yml` builds and tests on all three systems, then **drafts** a GitHub release.
3. Check the draft and publish it as the latest release. The website's `/download` page links to the latest release by file
   name, so keep the names in `electron-builder.yml` and publish nothing else as "latest".

## Not done yet

- **Code signing.** Windows shows a SmartScreen warning (and Smart App Control blocks the app); macOS needs "Open Anyway".
  Fixing this needs a Windows signing certificate or the Microsoft Store, and a paid Apple Developer account.
- **Automatic updates.** Help → Check for Updates opens the latest release. Automatic updates on macOS need signing first.
