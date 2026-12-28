# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""Makes words-and-spaces.ttf, in which each feature lets a word and its
neighbors depend on each other in a different way, and
words-and-spaces-calt.ttf, which has a feature that is on by default.

Usage: uv run --no-project --with fonttools python make_words_and_spaces_font.py OUT_DIR"""

import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.ttLib.tables._g_l_y_f import Glyph

WIDTHS = {".notdef": 500, "space": 250, "wide": 1000} | dict.fromkeys("abcde", 500)

FEATURES = """
lookup widen { sub a by wide; sub b by wide; sub space by wide; } widen;
lookup expand { sub d by d d d d; } expand;
feature ss01 { pos a <0 0 100 0> space <0 0 50 0>; } ss01;
feature ss02 { pos space b 100; } ss02;
feature ss03 { sub a space by wide; } ss03;
feature ss04 { sub space b by wide; } ss04;
feature ss05 { sub a space b' lookup widen; } ss05;
feature ss06 { sub a' lookup widen space b; } ss06;
feature ss07 { sub a space c space b' lookup widen; } ss07;
feature ss08 { sub a' lookup widen space c space b; } ss08;
feature ss09 { sub a space' lookup widen; } ss09;
feature ss10 { sub space' lookup widen b; } ss10;
feature ss11 { rsub a' space b by wide; } ss11;
feature ss12 { sub a' lookup widen space' b' space; } ss12;
feature ss13 { rsub a space b' by wide; } ss13;
feature ss14 { sub a' lookup widen space'; sub space' lookup widen b'; } ss14;
feature ss15 { sub space b' space' lookup widen; } ss15;
feature ss16 { sub d' lookup expand; sub b' lookup widen space [a .notdef]; } ss16;
feature ss17 {
    lookup first { sub a space' lookup widen; } first;
    lookup second { sub space b' lookup widen; } second;
    lookup third { sub space by wide; } third;
} ss17;
"""

CALT = """
lookup replace { sub space by e; } replace;
feature calt {
    lookup first { sub a' space' lookup replace; } first;
    lookup second { sub space b' by wide; } second;
    lookup third { sub e by space; } third;
} calt;
# Without this feature, HarfBuzz kerns by itself, and flags all glyphs.
feature kern { pos e e -10; } kern;
"""


def save(file_name, features):
    font = FontBuilder(1000, isTTF=True)
    font.setupGlyphOrder(list(WIDTHS))
    font.setupCharacterMap({ord(" "): "space"} | {ord(c): c for c in "abcde"})
    font.setupGlyf({name: Glyph() for name in WIDTHS})
    font.setupHorizontalMetrics({name: (width, 0) for name, width in WIDTHS.items()})
    font.setupHorizontalHeader(ascent=800, descent=-200)
    font.setupNameTable({"familyName": "Words and spaces", "styleName": "Regular"})
    font.setupOS2(
        sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200
    )
    font.setupPost()
    font.addOpenTypeFeatures(features)
    font.save(f"{sys.argv[1]}/{file_name}")


save("words-and-spaces.ttf", FEATURES)
save("words-and-spaces-calt.ttf", CALT)
