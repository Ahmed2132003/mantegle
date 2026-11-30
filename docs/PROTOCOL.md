# MT-3T PROTOCOL v1 (id 0cca6058) - FROZEN

Three tools, one fixed system. Nobody changes formats, section names, statuses or commands. A change = a new protocol version for ALL parts.

## Roles
- **GPT = analyst**: reads the part spec + attached progress/index, outputs (1) a PowerShell script that calls `tools/collect.py` and (2) a TASK BRIEF. Writes no product code.
- **Claude = implementer**: reads the context file + brief, outputs an MT-PATCH (NEW/EDIT/DELETE blocks), then MT-TESTS, MT-PUSH, MT-REPORT - in this order.
- **Instinct = applier**: saves Claude's answer to `handoff/<ID>_claude.txt`, runs `tools/apply_edits.py`, quick tests, `tools/progress.py --add-report`, commits and pushes branch `part/<ID>`. Never edits code by hand.
- **User**: runs the collect script, moves text between chats, pulls the branch, runs FULL tests + manual check, runs AFTER-VERIFIED.

## Rules
1. One part = one fresh chat per tool. No memory: everything a tool needs is in its prompt + attachments.
2. Progress lives in the repo: one file per part, `docs/progress/<ID>.md` (no merge conflicts between parallel parts). Statuses: TODO, APPLIED (applied, untested), VERIFIED (user tested), PARTIAL (carry-over), FAILED.
3. A part starts only when all its dependencies are VERIFIED (`python tools/progress.py --next`). A PARTIAL/FAILED part is re-run as the same id with scope = its CARRY-OVER / failure.
4. The engine rule: no behaviour change without the golden check `python montage.py --selftest`; features default OFF; never regenerate goldens to hide a failure.
5. Edits are exact: ANCHOR (unchanged line above) + BEFORE (exact, unique) + AFTER. `apply_edits.py` is all-or-nothing and writes `handoff/<ID>_apply_errors.txt` on failure (FIX-APPLY prompt).
6. Size budget per part: <= 12 files, ~700 changed lines, context <= 70000 chars. Overflow -> PARTIAL + exact CARRY-OVER.
7. Branch per part: `part/<ID>`; merge to main only after VERIFIED, with `--no-ff`.
8. `handoff/` is never committed (.gitignore).

## Claude answer format
OUTPUT FORMAT (exact - a tool parses it; nothing outside these sections)
=== MT-PATCH v1 | part <ID> | chunk 1/N ===
@@@ NEW path/to/new_file.py
<full file content>
@@@ END
@@@ EDIT path/to/existing_file.py
@@ ANCHOR
<the exact UNCHANGED line directly above BEFORE; write <BOF> if BEFORE starts at line 1>
@@ BEFORE
<exact existing lines, copied byte-for-byte from the context file>
@@ AFTER
<replacement lines>
@@@ END
@@@ DELETE path/to/old_file.py
@@@ END
=== END-CHUNK 1/N ===
 - One @@@ EDIT = one change. BEFORE must exist exactly once together with its ANCHOR (add lines until unique). To insert, repeat a neighbouring line in BEFORE and AFTER. Indentation is significant; keep the file's style.
 - Chunks: each <= ~16000 characters; stop after a chunk (end it with END-CHUNK i/N) and wait for the user to say "next". N = total chunks, decided up front.
 - After the LAST chunk, in the same message, continue with:
=== MT-TESTS ===
QUICK:
<PowerShell commands, <= 60 s, safe to run by the applier>
FULL:
<PowerShell commands the user runs after pulling the branch: part tests + python montage.py --selftest when the engine is touched>
=== MT-PUSH ===
git add -A
git commit -m "<ID>: <title>"
git push -u origin part/<ID>
=== MT-REPORT ===
PART: <ID>
STATUS: DONE | PARTIAL | BLOCKED
SUMMARY: 2-4 lines of what now exists
FILES: path (new|mod|del), ...
INTERFACES: exact public names + signatures added or changed that later parts rely on
DECISIONS: choices later parts must respect
DEVIATIONS: from the spec/brief, or none
TESTS: what was added and how to run it
CARRY-OVER: unfinished items (exact), or none
RISKS: or none
=== MT-END ===
Order is fixed: PATCH -> TESTS -> PUSH -> REPORT. No prose outside the sections.

## Report fields (all required)
PART, STATUS (DONE|PARTIAL|BLOCKED), SUMMARY, FILES, INTERFACES, DECISIONS, DEVIATIONS, TESTS, CARRY-OVER, RISKS.

## Commands
- `python tools/progress.py --next | --status | --set ID STATUS [--note ..] | --add-report FILE`
- `python tools/collect.py --bundle ID` (input for GPT) / `--part ID ...` (context for Claude) / `--index [--symbols]` / `--progress-view IDS`
- `python tools/apply_edits.py FILE... [--check]`
