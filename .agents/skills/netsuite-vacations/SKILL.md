---

name: "netsuite-vacations"
description: "List and file vacations of the signed-in NetSuite account with the netsuite-cli binary: \"file a vacation\", \"request annual leave\", \"book next week off in NetSuite\", \"what vacations do I have left\", \"how many days of annual leave remain\", \"list my absences\", \"cancel my vacation request\"."
---

## When to Use

Use when asked to list the NetSuite absences of a period, to show how much annual leave or other leave remains, or to file a leave request, for the account the CLI is signed in as. The tool is the `netsuite-cli` binary (run as `npx github:ilteoood/netsuite-cli`, no install needed). The four verbs are `vacations list`, `vacations balance`, `vacations report` and `vacations create`; `npx github:ilteoood/netsuite-cli vacations <verb> --help` lists the flags of one.

## Procedure

1. `npx github:ilteoood/netsuite-cli vacations list` prints the upcoming non-cancelled absences whose end date is today or later (type, start, end, status, days, id), sorted by start. `--from YYYY-MM-DD` and `--to YYYY-MM-DD` list another range; an absence that crosses a bound is listed in full.
2. `npx github:ilteoood/netsuite-cli vacations balance [--year YYYY]` prints the annual leave of one leave year, the current one by default: contractual, carried forward, entitlement, booked (approved), pending (awaiting approval) and remaining days. It counts like the NetSuite time-off dashboard, each absence as its recorded hours divided by 8 in every leave year it overlaps, so the numbers match what HR sees. It writes nothing.
   - `npx github:ilteoood/netsuite-cli vacations report [--date YYYY-MM-DD]` prints every leave pot (annual leave, ex-festività, training leave and the like) as the CloudTamers Leave Report page shows it on that date, today by default: period, entitlement, brought forward, taken, booked, available and available to date. Use it for any pot that is not annual leave. It writes nothing.
3. File one with `npx github:ilteoood/netsuite-cli vacations create --start YYYY-MM-DD [--end YYYY-MM-DD] --type "Annual Leave" [--memo <text>] [--reference <text>]`, which prints `Created <reference> (id <id>)`. `--end` defaults to `--start` and `--reference` to the type and the dates. The leave type is matched by substring, ignoring case and accents, against `Adoptive Leave`, `Annual Leave`, `Bank Holiday`, `Jury Service`, `Long Service Leave`, `Marriage Leave`, `Maternity`, `Parental Leave`, `Paternity`, `Sabbatical Paid`, `Sick Leave`, `Special Leave`, `Training`, `Unpaid Leave`, `Open Source Leave`, `Compassionate Leave`, `Conference Allowance Days`, `Event Leave`, `Study Leave`, `Carers Leave`, `Ex-Festività (IT)`, `Rol (IT)` and `Sabbatical Unpaid`. A number is taken as the leave type id, so a type missing from this list can still be filed (`--type 251`).
4. File it only when the user asked: it is a real approval request, created with status `Approval Requested`, and it notifies the approver. The CLI cannot edit or cancel a request afterwards; that happens in NetSuite.
5. The session flags are global and go before the resource: `npx github:ilteoood/netsuite-cli --cookie-file ~/cookie.txt vacations list`, `--json` for the raw result (a table or a sentence becomes JSON on every command). Without a cookie the CLI opens Chrome on the NetSuite sign-in page and caches the session in `~/.cache/netsuite-cli/session.json`. The account itself is only known from that cache or from `npx github:ilteoood/netsuite-cli login <url>`, which signs in on the pasted NetSuite sign-in page and stores it for the later sign-ins, so a cookie alone is not enough on a machine that never signed in through the browser.
6. A stuck browser profile is cleared on its own: `npx github:ilteoood/netsuite-cli --clear` removes `~/.cache/netsuite-cli` (the shared Chrome profile, the cached session and the stored login page) and exits. It stands alone and takes no command. Close every Chrome window before running it, and run `npx github:ilteoood/netsuite-cli login <url>` again afterwards, because the cleared cache held the account and the page; a machine that passes a cookie must leave the cookie out for that run.

## Pitfalls

- `vacations create` is a real approval request: it rejects an end date before the start (`The end date ... is before the start date ...`) and a range that overlaps any existing non-cancelled absence (`... overlaps ... (id ...)`), and there is no `--force`.
- Without flags `vacations list` hides what is already past: an absence whose end date is before today is not printed. Pass `--from` to look back; a `--to` before today without `--from` is refused. Cancelled requests are always omitted.
- The leave type is matched by substring (case-, accent- and whitespace-insensitive) against the fixed labels of step 3, or given as its numeric id, which the CLI passes on without checking it. An ambiguous fragment fails with `matches several ...`, an unknown one with `No ... matches "...". Closest: ...`; use the full label when unsure.
- A `Not counted` row of `vacations balance` is booked or pending annual leave that NetSuite holds with no recorded hours. The dashboard counts it as zero too, so the remaining days are higher than they should be until HR records the hours. Adjustments such as `Rol (IT)` print as separate balances and are not part of `Remaining`. A year with no allowance fails with exit code 1 and names the years that have one.
- `vacations report` has two "available" figures: `Available` is what remains at the end of the period, `To date` what remains of the entitlement accrued by the report date, which grows daily. Plan a year with `Available` (or `--date YYYY-12-31`). `Taken` and `Booked` split at the report date. Its annual leave can differ from `vacations balance`, which counts like the dashboard. It needs the CloudTamers bundle and fails with `The Leave Report is not available on this account` without it.
- There is no edit or cancel verb: a wrong request must be fixed in the NetSuite UI. Check the dates in the printed `Created ...` line before considering the task done.
- The session is a cached cookie that expires after roughly thirty idle minutes; every run probes it and the CLI signs in again through the browser when it has expired. Only one Chrome may run on the shared profile `~/.cache/netsuite-cli/browser-profile`, so close other runs or windows before retrying a `The browser could not be started` error.
- Errors go to stderr as `netsuite-cli: ...`. A usage error exits 1, a NetSuite or session failure exits 2.

## Verification

1. `npx github:ilteoood/netsuite-cli vacations list` shows the filed vacation with status `Approval Requested` and the expected start and end dates.
2. `npx github:ilteoood/netsuite-cli --json vacations list` returns the same request with the matching `startDate`, `endDate` and `statusLabel`.
3. A range that overlaps an existing absence is refused, which proves the new request did not duplicate a day.
4. `npx github:ilteoood/netsuite-cli vacations balance` shows the new request under `Pending` once it is filed as Annual Leave.
