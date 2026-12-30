A personal fork of [Firefox](https://github.com/mozilla-firefox/firefox), based on its `main` branch (Nightly).

The changes were written by LLMs, almost all of them by Claude (Opus 5.5 and 5.6). The exceptions are mainly about 50 patches by Mozilla's developers and contributors that upstream hasn't landed yet or has backed out, and two from [LibreWolf](https://codeberg.org/librewolf/source).

I use Windows builds of this myself, but: use at your own risk. It's tested mostly on Linux. The changes to code for macOS and Android have never been compiled.

UI changes:

- The window title is `Page title - https://example.com/`, with the address of the page instead of "Mozilla Firefox".
    - This includes private windows. The `privacy.exposeContentTitleInWindow` prefs, which hide the page title, no longer do anything.
- Most of the look from before the Nova redesign is still there: set `browser.nova.enabled` to `false` in `about:config`. Upstream locked this pref and keeps removing the old styles, which this fork puts back. (The old New Tab page is gone, though.)
- Right-click menus are shorter. These are gone:
    - "Search Google for …" (or another search engine)
    - "Bookmark…" on links
    - "Set Image as Desktop Background…"
    - "Email Image…", "Email Video…" and "Email Audio…"
- The English labels in right-click menus are in sentence case, e.g. "Open in new tab".
- Ctrl+Shift+C no longer opens the inspector on Windows and Linux, because it's too easy to hit by accident. You can assign another key in `about:keyboard`.
- `about:processes` shows memory in MB instead of rounding it to GB. On Windows and Linux, its gear button adds columns, such as wakeups, peak memory and uptime.

PDF viewer, mostly from [my fork of pdf.js](https://github.com/ludios/pdf.js):

- Pages are sharp at display scales such as 175% and 225%, where upstream [blurs them](https://bugzilla.mozilla.org/show_bug.cgi?id=1771184).
- `pdfjs.pageTintBackground` and `pdfjs.pageTintForeground` change the colors of the pages, like in SumatraPDF. For example, a background of `#bbbbbb` dims them.
- `pdfjs.enableSubpixelAA=false` draws text with grayscale antialiasing instead of ClearType.
- `@font-face` rules in `userContent.css` don't change the fonts in PDFs.

Privacy:

- Telemetry is disabled in normal builds (those without `MOZILLA_OFFICIAL`), and the full installer and the uninstaller don't send pings either.
    - The crash reporter still sends Mozilla a ping after a crash, unless you build with `--disable-crashreporter`.
    - Firefox still contacts Mozilla for other things, such as add-on updates and Remote Settings.
- `privacy.timezone_override` sets the time zone that websites see, e.g. `America/Los_Angeles`. Some sites may show more CAPTCHAs if your time zone doesn't fit your IP address. Sites for which you turned off Enhanced Tracking Protection still see the real one.
- Links and other things that you copy from the browser's menus in a private window stay out of the clipboard history of Windows, and of clipboard managers that support this.
- Websites that may not use your camera or microphone can't read your local IP address through WebRTC's `getStats()`.

Speed:

- Speedometer 3 takes about a quarter less time than before the changes: first 20% less, and later another 6%, both measured on Linux with PGO and LTO. Without extensions, the score is about 5% below that of Chrome 159.
    - Part of this comes from turning off the extra checks that Nightly has for finding bugs. Mozilla's release builds don't have most of them either, so the difference to those is probably smaller. I haven't measured it.
- Loading saved pages of popular sites with uBlock Origin and [my fork of Dark Reader](https://github.com/ludios/darkreader) takes about 20% less CPU time for most of them, partly because the scripts of extensions can access pages faster.
- Thousands of tabs are less of a problem. With 7,000 tabs that aren't loaded:
    - Switching tabs takes 2 ms instead of 23 ms, and "List all tabs" opens about ten times faster. (With more than 200 tabs, screen readers only find the rows in the middle of that list once they are scrolled into view.)
    - Saving the session, which happens up to every 15 seconds, usually blocks the browser for at most 20 ms instead of 230 to 300 ms.
- The address bar searches a large history faster: in a Windows VM, 110,000 pages took less than 0.2 s instead of 0.7 s.
- Small changes in big tables and grids, and in pages that use `:has()`, need much less layout and style work.
- On Windows, mouse moves, messages between processes and the search for gamepads take less CPU time.
- Websites that store many small files (OPFS) don't have to wait for the disk several times for each file.

Security:

- There are several hundred fixes and additional checks. Most of them limit what a web page can do after it has taken over its process with an exploit, e.g. read your saved addresses and cards, or act in the name of another site. They don't cover everything.
- Requests from popups, frames and service workers no longer get around the prompt for access to your local network. A frame from another origin only gets access if the page around it allows that, with `allow="local-network"`, or `allow="loopback-network"` for localhost.
- Like Mozilla's release builds, this fork doesn't have Nightly's diagnostic assertions, which stop some memory corruption early. By default, it also lacks PHC, which catches some memory bugs in release builds.

Other bug fixes, many of them from patches that are still in review at Mozilla:

- Windows and Linux: The window that you closed last comes back at the next start, even if a private window was still open when you quit.
- PgUp, PgDn, Home and End no longer show an empty area for a moment if smooth scrolling is off, which is the default if "Animation effects" are off in Windows. (They still do if you zoomed in by pinching, or if the page snaps to scroll positions.)
- Copying the beginning of a URL from the address bar no longer turns `%26` into `%2526`.
- Opening the save dialog no longer freezes the browser if the last download directory is on a sleeping disk, or on a network share that doesn't answer.
- Firefox no longer loses data or hangs in some cases when an extension filters a response (`webRequest.filterResponseData()`).
- The prompt for installing an add-on shows again which site asked.
- Link previews show their image again.
- Linux: Dropping several files from Dolphin opens each of them only once. Switching to Firefox with Alt+Tab during a drag no longer crashes it on GNOME with Wayland.

I don't publish builds, and there are no automatic updates. To build it, clone the `prime` branch of this repository, run `./mach bootstrap`, and then `./mach build`. When the first one asks, choose "Firefox for Desktop" and not its artifact mode, which downloads Mozilla's compiled code. [Mozilla's guide](https://source.firefox.dev/docs/setup/index.html) lists what you need before that, but it would have you build Mozilla's source. [PGO](build/docs/pgo.md) makes the browser faster; its training runs with uBlock Origin and Dark Reader installed here.

Please don't report bugs in this fork to Mozilla, unless they also happen in Firefox Nightly. The commit messages have the details of all changes, and [TODO.perf.md](TODO.perf.md) has more measurements.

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
