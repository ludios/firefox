# Building and testing on NixOS

Since 2026-12-25 the user allows builds and tests on xclank and aclank (before that, see `No local build.md`), but nothing big may start while the load average is above 60 or more than 90 GB of RAM is in use. The scripts for this are in `~/tmp/ffperf/` (`env.bash`, `gate`, `wk`, `xt`, `rbuild`, `rtests`, `results/t/tests.sh`); `TODO.perf.md` describes them. If that directory is gone, this is what they do:

- Toolchain: `nix print-dev-env` of nixpkgs' `firefox-unwrapped` gives an environment that builds this tree. Unset `AS`, `NIX_ENFORCE_NO_NATIVE` and hardening, drop `-ggdb`, and use `--disable-bootstrap`, `--with-wasi-sysroot`, `--with-libclang-path` and `MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=system` (`none` for `mach wpt`). `mach build` starts one job per CPU unless it gets `-j`.
- Keep the source and objdir outside Syncthing. `cp -a --reflink=always` copies both in seconds, and `bwrap --bind COPY ORIGINAL_PATH` makes the copy's objdir valid, so each subagent can have its own incremental build. A copied clone needs `gc.auto 0`, or git repacks each one.
- Runs of `mach mochitest` with the same objdir overwrite each other's list of tests. Run each in `bwrap --overlay-src COPY --tmp-overlay ORIGINAL_PATH`, and with `--unshare-net`, so that the test servers don't fight over ports.
- `--headless` has no drag service, and windows report wrong positions: about a dozen browser tests fail or hang. They pass with Xvfb and openbox.
- Tests with audio time out without an audio device, some reftests in `font-face`, `text` and `bidi` need other fonts, and the print tests in WPT fail with the fork's pdf.js: compare failures with an unchanged build before looking for a bug.
- clang-cl on Linux compiles single objects for Windows with the MSVC and SDK headers from the packages that `build/vs/vs2026.yaml` lists, which catches most mistakes in `XP_WIN` code.
