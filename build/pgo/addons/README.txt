profileserver.py installs every XPI in this directory for PGO training.

ublock_origin-1.76.6.xpi: uBlock Origin, GPL-3.0 (LICENSE.txt inside the XPI)
Source: https://github.com/gorhill/uBlock/tree/1.76.6
This is the file signed by addons.mozilla.org, unmodified.

darkreader-4.9.138-ludios.xpi: a fork of Dark Reader, under the license below
Source: https://github.com/ludios/darkreader/tree/716cd95089a4c9fd6f704a07b2b793e73ea59448
Built with: npm ci --ignore-scripts && TZ=UTC npm run build:firefox
It contains Malevic 0.20.4 (https://github.com/alexanderby/malevic), under the
same license, Copyright (c) 2026 Alexander Shutau.
It isn't signed, so builds with MOZ_REQUIRE_SIGNING train without it.

MIT License

Copyright (c) 2026 Dark Reader Ltd.

All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
