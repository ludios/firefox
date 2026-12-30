A personal fork of [Firefox](https://github.com/mozilla-firefox/firefox), based on its `main` branch (Nightly).

The changes were written by LLMs, almost all of them by Claude (Opus 5.5 and 5.6). The exceptions are about 50 patches by Mozilla's developers and contributors that upstream hasn't landed yet or has backed out, and two from [LibreWolf](https://codeberg.org/librewolf/source).

I use Windows builds of this myself, but: use at your own risk. It's tested mostly on Linux. The changes to code for macOS and Android have never been compiled.

UI changes:

- The window title is `Page title - https://example.com/`, with the address of the page instead of "Mozilla Firefox".
    - This includes private windows. The `privacy.exposeContentTitleInWindow` prefs, which hide the page title, no longer do anything.
- The look from before the Nova redesign is still there: set `browser.nova.enabled` to `false` in `about:config`. Upstream locked this pref and keeps removing the old styles, which this fork puts back. (The old New Tab page is gone, though.)
- Right-click menus are shorter. These are gone:
    - "Search Google for …"
    - "Bookmark…" on links
    - "Set Image as Desktop Background…"
    - "Email Image…", "Email Video…" and "Email Audio…"
- The labels in right-click menus are in sentence case, e.g. "Open link in new tab".
- Ctrl+Shift+C no longer opens the inspector on Windows and Linux, because it's too easy to hit by accident. You can assign another key in `about:keyboard`.
- `about:processes` shows memory in MB instead of rounding it to GB. Its gear button adds columns, such as wakeups, peak memory and uptime.

PDF viewer, from [my fork of pdf.js](https://github.com/ludios/pdf.js):

- Pages are sharp at display scales such as 175% and 225%, where upstream [blurs them](https://bugzilla.mozilla.org/show_bug.cgi?id=1771184).
- `pdfjs.pageTintBackground` and `pdfjs.pageTintForeground` change the colors of the pages, like in SumatraPDF. For example, a background of `#bbbbbb` dims them.
- `pdfjs.enableSubpixelAA=false` draws text with grayscale antialiasing instead of ClearType.
- `@font-face` rules in `userContent.css` don't change the fonts in PDFs.

Privacy:

- Telemetry is disabled at compile time, and the installer and uninstaller don't send anything either. Firefox still contacts Mozilla for other things, such as add-on updates and Remote Settings.
- `privacy.timezone_override` sets the time zone that websites see, e.g. `America/Los_Angeles`. Some sites may show more CAPTCHAs if your time zone doesn't fit your IP address.
- Links and other things that you copy from the browser's menus in a private window stay out of the clipboard history of Windows, and of clipboard managers that support this.
- Websites that may not use your camera or microphone can't read your local IP address through WebRTC's `getStats()`.

Speed:

- Speedometer 3 takes about a quarter less time than before the changes, on Linux with the same build options (PGO and LTO). Its score is about 5% below Chrome's.
    - Part of this comes from turning off the extra checks that Nightly has for finding bugs. Mozilla's release builds don't have most of them either, so compared with those, the difference is smaller.
- Loading pages with uBlock Origin and Dark Reader takes about 20% less CPU time on most of the sites I tried, partly because the scripts of extensions can access pages faster.
- Thousands of tabs are less of a problem. With 7,000 tabs:
    - Switching tabs takes 2 ms instead of 23 ms, and "List all tabs" opens about ten times faster.
    - Saving the session, which happens up to every 15 seconds, no longer freezes the browser for a third of a second.
- The address bar searches a large history about four times faster on Windows.
- Small changes in big tables and grids, and in pages that use `:has()`, need much less layout and style work.
- On Windows, mouse moves, messages between processes and the search for gamepads take less CPU time.
- Websites that store many small files (OPFS) don't have to wait for the disk several times for each file.

Security:

- There are several hundred fixes and additional checks. Most of them limit what a web page can do after it has taken over its process with an exploit, e.g. read your saved addresses and cards, or act in the name of another site. They don't cover everything.
- Websites can no longer use popups, frames or service workers to get around the prompt for access to your local network. A frame from another site only gets access if the page around it allows that (`allow="local-network"`).
- Like Mozilla's release builds, this fork doesn't have Nightly's diagnostic assertions, which stop some memory corruption early. It also lacks PHC, which release builds do have.

Other bug fixes, many of them from patches that are still in review at Mozilla:

- The window that you closed last comes back at the next start, even if a private window was still open when you quit.
- Copying the beginning of a URL from the address bar no longer turns `%26` into `%2526`.
- The save dialog no longer freezes the browser if the last download directory is on a sleeping disk, or on a network share that doesn't answer.
- Responses no longer hang or lose data if an extension filters them (`webRequest.filterResponseData()`).
- The prompt for installing an add-on shows again which site asked.
- Link previews show their image again.
- Linux: Dropping several files from Dolphin opens each of them only once. Switching to Firefox with Alt+Tab during a drag no longer crashes it on GNOME with Wayland.

The commit messages have the details, and [TODO.perf.md](TODO.perf.md) has more measurements. I don't publish builds, so [build it yourself](https://source.firefox.dev/docs/setup/index.html), preferably [with PGO](build/docs/pgo.md), whose training runs with uBlock Origin and Dark Reader installed here.

---

## Upstream's README

![Firefox Browser](./docs/readme/readme-banner.svg)

[Firefox](https://firefox.com/) is a fast, reliable and private web browser from the non-profit [Mozilla organization](https://mozilla.org/).

### Contributing

To learn how to contribute to Firefox read the [Firefox Contributors' Quick Reference document](https://source.firefox.dev/docs/contributing/contribution_quickref.html).

We use [bugzilla.mozilla.org](https://bugzilla.mozilla.org/) as our issue tracker, please file bugs there.

### Resources

* [Firefox Source Docs](https://source.firefox.dev/docs/) is our primary documentation repository
* Nightly development builds can be downloaded from [Firefox Nightly page](https://www.mozilla.org/firefox/channel/desktop/#nightly)

If you have a question about developing Firefox, and can't find the solution
on [Firefox Source Docs](https://source.firefox.dev/docs/), you can try asking your question on Matrix at
chat.mozilla.org in the [Introduction channel](https://chat.mozilla.org/#/room/#introduction:mozilla.org).
