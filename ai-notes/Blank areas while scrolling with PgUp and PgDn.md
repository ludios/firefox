# Blank areas while scrolling with PgUp and PgDn

In December 2026 the user reported that Firefox on Windows with NVIDIA flashes the part of a page that isn't painted yet almost black for a frame or so while PgUp or PgDn is held, e.g. on https://www.anthropic.com/constitution and https://unbook.ludios.org/samples/Time_to_Use_the_Modern_Digital_Publishing_Format.epub.html. Chrome doesn't do that.

## Cause

It happens on Linux too, when page scrolls are instant: `general.smoothScroll` = false, which is also the default with reduced motion ("Animation effects" off in Windows 11, `ui.prefersReducedMotion` = 1).

With the default prefs, the displayport reaches 312.5 screen px beyond a viewport that is 250 to 2000 screen px high, plus what the alignment adds (`CalculateDisplayPortSize`), and PgDn usually goes further than that. There were three ways to a blank area:

1. If the page or an extension has a non-passive listener for key events, the main thread handles the key. It then asked APZ to scroll, in a transaction with a paint of the old position. Fixed in `ScrollContainerFrame::ScrollBy` (81e9971ff032, 1c2cacea0cf3), which also covers `scrollByPages()` and `scrollByLines()`. Upstream: bug 2039711 proposes this, bug 2012364 has the symptom and a patch for a larger displayport.
2. If APZ handles the key itself, it shows the new position one frame after it has sampled it, painted or not. So there was a blank area if the page needed longer than that to paint. APZ now leaves a key to the main thread if the destination isn't painted (`AsyncPanZoomController::KeyScrollNeedsPaint`, 6bf4e17fdae4, 554299edc15d, 8ef52f1facd8, 716c14a429b7). So on a page that is stuck, PgDn waits instead of showing a blank page.
3. `ScrollFrame` in `APZCCallbackHelper.cpp` could place the displayport around an old position, if the main thread had scrolled since APZ sent its request, and rounding made APZ's visual and layout offsets differ (1d735d7c12ee, 14a0718d9232). Not specific to keys, but only seen with them.

Not fixed:

- With smooth scrolling on, a page that takes 30 ms per frame still has blank areas (constitution: 9 of 159 frames, up to 45% of the height; none at 12 ms).
- While pinch-zoomed, and in scrollers with snap points, APZ still does instant scrolls by key.
- If APZ has scrolled by wheel and the main thread hasn't heard of it yet, a page scroll near the start or the end of the page can come out shorter than a page.
- If page scrolls are instant but other scrolls are smooth (`general.smoothScroll.pages` = false), a page scroll to an unpainted area drops the rest of a smooth scroll that is still running.

Two things that look like bugs of the fix but aren't: at the end of a nested scroller, PgDn doesn't go on to scroll the page around it if APZ handles the key, because `KeyboardBlockState::AllowScrollHandoff` is always false (as upstream). And in a scroller that is taller than the window, all instant key scrolls go to the main thread, because its part outside of the window is never painted.

`apz.danger_zone_y` = 2000 (default 100) makes the displayport larger. In an unpatched build it alone also removed the gaps for PgUp and PgDn, even at 30 ms per frame, and those with smooth scrolling. At 60 ms per frame fewer gaps remained (constitution: 6 frames, up to 18% of the height), and End still showed a blank page. CPU time while scrolling the constitution rose by 16% with instant and 3% with smooth scrolling (medians of 3 noisy runs).

## The color of the gap

It is the page's canvas color, which is the background of `<html>`, or of `<body>` if `<html>` has none:

| Page | Without Dark Reader | With Dark Reader |
|---|---|---|
| constitution | 250,249,245 | 24,26,27 |
| unbook | 136,136,136 | 24,26,27 |

Dark mode doesn't change these, neither in Windows 11 nor with `ui.systemUsesDarkTheme`. It does (28,27,34) for pages with `color-scheme: light dark` that have a light background only on an element inside of `<body>`. So Dark Reader is the likely source of the black, but the user wasn't sure whether it was on. Black on a light page was never reproduced. The fix itself has only been tested on Linux, and nobody has tested NVIDIA or Windows 10 at all.

## Measurements

Share of composited frames in which part of the viewport wasn't painted, from APZ's log, on aclank with reduced motion:

| | before | after |
|---|---|---|
| constitution, PgDn, 2560x1440 at 60 Hz | 40 of 134, up to 59% of the height | 0 of 129 |
| constitution, PgDn, 4K at 144 Hz | 48 of 271 | 0 of 263 |
| unbook with a key listener | 10 of 65 | 0 of 60 |
| unbook, PgDn, page busy for 30 ms per frame | 6 of 35 | 0 of 36 |
| constitution, PgDn, page busy for 30 ms per frame | 34 of 68 (from the pixels) | 0 of 69 |

PgUp, Home and End were also at 0 afterwards.

## How to measure

Scripts in `~/tmp/pgdn` on xclank and aclank. They run Firefox in a private headless sway on the real GPU, hold a key and record each composited frame:

- `ab.sh BUILD...` runs all cases for the builds behind `ff-BUILD`, and `busy2.sh BUILD...` those with a busy page. "ahead" counts blank frames for PgDn and End, "behind" for PgUp and Home. The other one of the two is the area already scrolled past; `flat.py` finds the gaps in the pixels wherever they are.
- `cbu.sh PAGE MODE SCALE NAME [OPTIONS]` runs one case. `flat.py DIR X0 X1` then prints each gap over 20% of the height, with its color.
- For Windows: `~/tmp/pgdn-win` on xclank.

The test is `helper_instant_page_scroll.html`, run by `test_group_keyboard.html`. Mochitest leaves the browser open if it gets only one test file, which looks like a hang.

The tests for `scrollend` after a key (`helper_keyboard_scrollend.html`) only run on Windows and macOS. `scrollend-event-fired-after-layout-clamping.html` (WPT) covers the case that is easy to break when changing who posts that event.
