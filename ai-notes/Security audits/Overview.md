# Security audits

Each audit took six weeks of upstream's security fixes and looked for incomplete ones and for the same mistake nearby.

The reports say how to use holes that upstream still has. On 2026-12-31 the user decided to publish them with the fork. That doesn't cover filing bugs: `../Upstream bugs to report.md`.

| Audit | Upstream fixes landed | Findings | Fixed in the fork | Scratch directory (reproducers in `work/`) |
|---|---|---|---|---|
| First | 2026-11-13 to 12-24 | about 145, with the second round | yes, except "Known holes that are left" in `../Security fixes that upstream lacks.md` | `~/tmp/secvar-2026-12-25` |
| Second | 2026-10-02 to 11-13 | see `Findings/` | yes, except low-impact ones | `~/tmp/secvar2-2026-12-26` |
| Third | 2026-08-21 to 10-02 | 37 | yes, except low-impact ones | `~/tmp/secaudit3` |
| Fourth | 2026-07-10 to 08-21 | 50 | in progress since 2026-12-31 | `~/tmp/secaudit4` |

A fifth audit (before 2026-07-10) started on 2026-12-31 in another session. Fixes since 2026-12-24 haven't been audited.

- `Everything the first three audits found.md`: short list, for checking whether something is new.
- `Findings/`: one report for each area, with a verdict for each upstream bug, weak leads and what wasn't covered. `Fixes/`: what was done about them, dropped or left.
- `Brief for the auditors.md`, `Brief for the fixers.md`: the prompts that the agents got; good to reuse.
- Hashes in `Fixes/` are of the working copies, not of `prime`: look commits up by subject.
