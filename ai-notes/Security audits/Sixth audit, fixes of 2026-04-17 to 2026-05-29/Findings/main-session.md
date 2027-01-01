# main-session: the one bug that was in no group's list

Paths and lines are for `/home/at/tmp/secaudit6-src`. The split into groups had left it over, so the main session read it. gfx-canvas-image had looked at it too, without being asked.

| Bug | What | Result |
|---|---|---|
| 2022252 (fix a8effbdf3a54, test 2c27af2ed0d8 of bug 2038910) | size arithmetic of BMPs in ICO files: signed and unchecked sizes, a missing check that the BMP had been decoded before the mask was applied | complete, no variants found. nsICODecoder.cpp and nsBMPDecoder.cpp read nearly whole, Downscaler.cpp read. `PrepareForMask` compares the buffer's length with the size that the mask is written for; `expectedLength` and the indexes can't overflow for a surface that could be allocated |

## Weak lead

- The ICO decoder can select an entry that is narrower or lower than the output size. `nsICODecoder::FinishDirEntry` (image/decoders/nsICODecoder.cpp:302) wants the bit depth of each better match to be at least that of the last one, but the intrinsic size comes from another entry. With the entries 16x4 (24 bits), 4x15 (32 bits), 8x9 (24 bits) shown at 8x8, it takes 4x15. Debug builds stop at "Output size will result in upscaling" (image/Decoder.cpp:472); in an optimized build `DownscalingFilter::Configure` refuses the sizes, so the image fails to load. Run: `timeout 100 python3 /home/at/tmp/secaudit6/work/main-session/ico.py ff` (or `ffdbg`). Upstream too.
