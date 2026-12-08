# No local build

This checkout isn't built on this machine: `obj-x86_64-pc-linux-gnu/` holds only test manifests (no `dist/bin`), and mach's bootstrapped toolchains (e.g. `~/.mozbuild/clang/bin/clang`) can't run because NixOS here has no `/lib64/ld-linux-x86-64.so.2`. The user builds `prime` elsewhere.

- Don't start `./mach build` or `./mach test` without asking; commit and list the tests for the user to run.
- `./mach lint` works for its Python linters once `~/.mozbuild/mozcheck/mozcheck` is patched with `patchelf --set-interpreter` (mach downloads a new one when upstream updates it). eslint and stylelint can't run: mach sets them up with npm, which `~/bin/npm` refuses. Check C++ formatting with the system `git clang-format --diff` and JS with the system `prettier --check`.
