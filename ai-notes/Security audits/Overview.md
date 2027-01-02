# Security audits

Each audit took six weeks of upstream's security fixes and looked for incomplete ones and for the same mistake nearby.

The reports say how to use holes that upstream still has, and, where the table doesn't say that they are fixed, the fork too. On 2026-12-31 the user decided to publish them with the fork. That doesn't cover filing bugs: [Upstream bugs to report](<../Upstream bugs to report.md>).

| Audit | Upstream fixes landed | Findings | Fixed in the fork | Scratch directory (reproducers in `work/`) |
|---|---|---|---|---|
| [First](<First audit, fixes of 2026-11-13 to 2026-12-24/>) | 2026-11-13 to 12-24 | about 145, with the second round | yes, except "Known holes that are left" in [Security fixes that upstream lacks](<../Security fixes that upstream lacks.md>) | `~/tmp/secvar-2026-12-25` |
| [Second](<Second audit, fixes of 2026-10-02 to 2026-11-13/>) | 2026-10-02 to 11-13 | 38 | yes, except low-impact ones | `~/tmp/secvar2-2026-12-26` |
| [Third](<Third audit, fixes of 2026-08-21 to 2026-10-02/>) | 2026-08-21 to 10-02 | 37 | yes, except low-impact ones | `~/tmp/secaudit3` |
| [Fourth](<Fourth audit, fixes of 2026-07-10 to 2026-08-21/>) | 2026-07-10 to 08-21 | [50](<Fourth audit, fixes of 2026-07-10 to 2026-08-21/All findings.md>) | yes, except low-impact ones and E4 | `~/tmp/secaudit4` |
| [Fifth](<Fifth audit, fixes of 2026-05-29 to 2026-07-10/>) | 2026-05-29 to 07-10 | [54](<Fifth audit, fixes of 2026-05-29 to 2026-07-10/All findings.md>) | yes, except 5A4, 5A7, 5G2, parts of 5A2, 5C8 and 5E3, and those that are only for Android | `~/tmp/secaudit5` |
| [Sixth](<Sixth audit, fixes of 2026-04-17 to 2026-05-29/>) | 2026-04-17 to 05-29 | [35](<Sixth audit, fixes of 2026-04-17 to 2026-05-29/All findings.md>) | yes, except parts of 6A2, 6H3 and 6I1 | `~/tmp/secaudit6` |
| [Seventh](<Seventh audit, fixes of 2026-03-06 to 2026-04-17/>) | 2026-03-06 to 04-17 | [31](<Seventh audit, fixes of 2026-03-06 to 2026-04-17/All findings.md>) | yes, except part of 7E2 | `~/tmp/secaudit7` |
| [Eighth](<Eighth audit, fixes of 2026-01-23 to 2026-03-06/>) | 2026-01-23 to 03-06 | [17](<Eighth audit, fixes of 2026-01-23 to 2026-03-06/All findings.md>) | no | `~/tmp/secaudit8` |

Not audited: fixes since 2026-12-24, and those before 2026-01-23 14:22 UTC.

- To check whether something is new: [Everything the first three audits found](<Everything the first three audits found.md>), and the `All findings.md` of the fourth and of each later one. The reports call the first `known.md`; in the fifth's it also has the fourth's list, so A5 there means that one, not 5A5. In those of the sixth to the eighth it also has those of the audits in between; there too, an ID without a number in front, such as B3, is one of the fourth's.
- `Findings/`: one report for each area, with verdicts on upstream's fixes, weak leads and what wasn't covered. `Fixes/`: what was done about them, dropped or left. Those of the sixth audit are in the seventh's, except 6B1 and 6K3, which are in `ipc.md` of the fifth's.
- `Brief for the auditors.md`, `Brief for the fixers.md`: the prompts that the agents got. Before you reuse one, replace the paths, base commits, build names and the `Session-file`.
- Hashes of the fork's commits were updated by subject on 2026-12-31. Those of trees that were read or built are old, and so are about 20 whose commits were squashed or renamed.
- `/tmp/secvar` and `/tmp/secvar2` in the reports are the first two scratch directories.
