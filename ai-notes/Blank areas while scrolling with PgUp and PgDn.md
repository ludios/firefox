# Blank areas while scrolling with PgUp and PgDn

In December 2026 the user reported that Firefox on Windows with NVIDIA flashes the part of a page that isn't painted yet almost black for a frame or so while PgUp or PgDn is held, e.g. on https://www.anthropic.com/constitution and https://unbook.ludios.org/samples/Time_to_Use_the_Modern_Digital_Publishing_Format.epub.html. Chrome doesn't do that.

## Cause

It happens on Linux too, when page scrolls are instant: `general.smoothScroll` = false, or reduced motion ("Animation effects" off in Windows, `ui.prefersReducedMotion` = 1).

The displayport reaches only 312.5 px beyond a viewport that is 250 to 2000 px high, plus up to one alignment step (`CalculateDisplayPortSize`), and PgDn goes further than that. There were three ways to a blank area:

1. If the page or an extension listens for key events, the main thread handles the key. It then asked APZ to scroll, in a transaction with a paint of the old position. That was blank for a frame each time. Fixed in `ScrollContainerFrame::ScrollBy` (e683f114c9b1). Upstream: bug 2039711 proposes this, bug 2012364 has the symptom and a patch for a larger displayport.
2. Otherwise APZ handles the key itself. It shows the new position after one more frame, so it was blank if the page needed longer than that to paint. APZ now leaves these keys to the main thread (`APZCTreeManager::ReceiveInputEvent`, 4033092d0761). So on a page that is stuck, PgDn waits instead of showing a blank page. Arrow keys still go to APZ.
3. `ScrollFrame` in `APZCCallbackHelper.cpp` could place the displayport around an old position, if the main thread had scrolled since APZ sent its request, and rounding made APZ's visual and layout offsets differ (640dca5ec675). Not specific to keys, but only seen with them.

Not fixed: with smooth scrolling on, a page that takes 30 ms per frame still has blank areas (constitution: 9 of 159 frames, up to 45% of the height; none at 12 ms). The same goes for all other scrolling that APZ does.

## The color of the gap

It is the page's canvas color, which is the background of `<html>`, or of `<body>` if `<html>` has none:

| Page | Without Dark Reader | With Dark Reader |
|---|---|---|
| constitution | 250,249,245 | 24,26,27 |
| unbook | 136,136,136 | 24,26,27 |

Dark mode doesn't change these, neither in Windows nor with `ui.systemUsesDarkTheme`. It does (28,27,34) for pages with `color-scheme: light dark` that have a light background only on an element inside of `<body>`. So Dark Reader is the likely source of the black, but the user wasn't sure whether it was on. Black on a light page was never reproduced, and nobody has tested NVIDIA or Windows 10.

## Measurements

Share of composited frames in which part of the viewport wasn't painted, from APZ's log, on aclank with reduced motion:

| | before | after |
|---|---|---|
| constitution, PgDn, 2560x1440 at 60 Hz | 40 of 134, up to 59% of the height | 0 |
| constitution, PgDn, 4K at 144 Hz | 48 of 271 | 0 |
| unbook with a key listener | 10 of 65 | 0 |
| unbook, PgDn, page busy for 30 ms per frame | 6 of 35 | 0 |
| unbook, PgDn, page busy for 60 ms per frame | most of the 20 | 0 |

PgUp, Home and End were also at 0 afterwards.

## How to measure

Scripts in `~/tmp/pgdn` on xclank and aclank. They run Firefox in a private headless sway on the real GPU, hold a key and record each composited frame:

- `ab.sh BUILD...` runs all cases for the builds behind `ff-BUILD`, and `busy2.sh BUILD...` those with a busy page. "ahead" counts blank frames for PgDn and End, "behind" for PgUp and Home. The other one of the two is the area already scrolled past, which is harmless.
- `cbu.sh PAGE MODE SCALE NAME [OPTIONS]` runs one case. `flat.py DIR X0 X1` then finds the gaps in the pixels, with their color.
- For Windows: `~/tmp/pgdn-win` on xclank.

The test is `helper_instant_page_scroll.html`. Mochitest leaves the browser open if it gets only one test file, which looks like a hang.
