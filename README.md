# netsuite-cli

Command-line client for the NetSuite timesheet and vacation records of the signed-in employee. It reads and writes the weekly timesheet over the NetSuite REST API and files vacation requests on the same account.

## Installation

Requires Node.js 26 or newer. `npm install` downloads the Chrome for Testing build that the sign-in uses.

```bash
npm install
npm link        # optional: puts `netsuite-cli` on the PATH
```

Without `npm link`, run `node bin/netsuite-cli.mjs` instead of `netsuite-cli`. `npm test` runs the test suite.

## Authentication

Sign in once with the NetSuite sign-in page:

```bash
netsuite-cli login 'https://accounts.google.com/o/saml2/initsso?idpid=C00example&spid=0000000000000000&forceauthn=false'
```

A headful Chrome window opens on that page and waits for you to sign in. The window closes by itself once the session cookie is captured, and the command prints the account it found. The page is stored with the session, so `netsuite-cli login` with no argument opens the stored page again; the URL is only needed the first time and after `--clear`, because it is the only way to learn which account to use. Every other command signs in the same way when the cached session is missing or expired, with no flag to pass, but without a window, so the command works on a machine with no display. That sign-in can only finish while the shared browser profile still holds a live identity-provider session; when it cannot, the command stops and asks for `netsuite-cli login`.

The browser uses one shared profile in `~/.cache/netsuite-cli/browser-profile`, so the identity provider usually remembers the account and later sign-ins need no typing. The captured session cookie and its account are cached in `~/.cache/netsuite-cli/session.json`, readable only by you (mode 600). The cookies of the identity provider sign-in are cached next to it in `~/.cache/netsuite-cli/login-cookies.json`, also mode 600, and are replayed into the browser on the next sign-in so that the identity provider does not ask for the account again.
Run `netsuite-cli --clear` to remove the profile, the cached session, the login cookies and the stored login page. The next sign-in needs the page again, because the cleared cache is the only place the account and the page are kept; a machine that passes a cookie must leave the cookie out for that run.

Every run probes the cached session first. If it has expired, the CLI signs in again through the same browser profile and retries the request, so normal use does not require re-entering credentials. That sign-in runs headless; only `netsuite-cli login` opens a window, because that is the one you do by hand. The browser is the Chrome for Testing build downloaded by `puppeteer`. In a container that runs as root it needs `PUPPETEER_DANGEROUS_NO_SANDBOX=true`, because Chrome refuses to start as root with its sandbox on. It starts with `--disable-dev-shm-usage`, so a container with a small `/dev/shm` does not kill the renderer, and with `--password-store=basic`, so a machine without a desktop keyring still reads and writes the profile cookies. It also disables Chrome's Device Bound Session Credentials (`--disable-features=EnableBoundSessionCredentials,…`), which would otherwise tie the identity provider session to a key in the Secure Enclave or TPM of the machine and make an exported profile stop signing in elsewhere.

On a machine that cannot run a browser, provide the cookie instead:

```bash
netsuite-cli --cookie-file ~/netsuite-cookie.txt vacations list
export NETSUITE_COOKIE='JSESSIONID=…'
netsuite-cli vacations list
```

The file may contain the raw `Cookie` header value; only `JSESSIONID` is needed, and a leading `Cookie:` is ignored. The account still comes from the cached session, so a cookie-only machine needs the `session.json` produced by an earlier browser sign-in. The cookie is checked before any command runs, and an expired one fails fast with an actionable error.

## Global flags

Global flags must come before the resource:

| Flag                   | Meaning                                         |
| ---------------------- | ----------------------------------------------- |
| `--cookie-file <path>` | Read the session cookie from a file, no browser |
| `--json`               | Print the result as JSON                        |

`--help` works anywhere: `netsuite-cli --help` lists the resources, `netsuite-cli <resource> --help` lists the verbs of one resource, and `netsuite-cli <resource> <verb> --help` lists the flags of one command.

`--clear` is a standalone flag: it takes no command and cannot be combined with one.

## Clearing the profile

`--clear` removes the whole `~/.cache/netsuite-cli` directory: the shared Chrome profile, the cached session, the login cookies and the stored login page. Use it when the profile is locked, corrupted, or holds an account that must be forgotten. The flag stands alone and cannot be combined with a command. Close every Chrome window first, because a running Chrome keeps writing to the profile while it is being removed.

```bash
netsuite-cli --clear
```

```text
Removed /home/user/.cache/netsuite-cli and its contents (browser profile, cached session, login cookies and login page)
```

The next sign-in needs `netsuite-cli login <url>` again from a fresh profile, because the cleared cache held the account and the page; a machine that passes a cookie must leave the cookie out for that run.

## Commands

| Command             | Purpose                                            |
| ------------------- | -------------------------------------------------- |
| `projects list`     | List the projects available for the timesheet      |
| `tasks list`        | List the tasks one project offers to the timesheet |
| `vacations list`    | List the vacations of a date range                 |
| `vacations balance` | Show the annual leave remaining in a year          |
| `vacations report`  | Show every leave pot of the Leave Report           |
| `vacations create`  | Create a vacation request                          |
| `vacations cancel`  | Cancel a vacation request                          |
| `timesheet list`    | List the entries of one week of the timesheet      |
| `timesheet fill`    | Fill a week of the timesheet with one project      |
| `timesheet add`     | Add one row to the timesheet of a date             |
| `timesheet submit`  | Submit one week of the timesheet for approval      |
| `timesheet retract` | Retract one week so its hours can be filled again  |
| `profile export`    | Export the login browser profile                   |
| `profile import`    | Import a browser profile archive                   |

### `projects list`

Lists the projects offered by the timesheet page of the current week.

```bash
netsuite-cli projects list
```

```text
Project                          Id
Acme Platform                    1234
Internal Tools                   1240
```

```bash
netsuite-cli --json projects list
```

### `tasks list`

Lists the tasks the given project offers to the timesheet of the current week. `--project` is required and is matched case-insensitively by substring, exactly as `timesheet fill` and `timesheet add` match it, so the names and ids it prints are the ones those commands accept.

```bash
netsuite-cli tasks list --project acme
```

```text
Task    Id
Task 2  2002
```

```bash
netsuite-cli --json tasks list --project acme
```

A task name is unique within its project, not across the account, so pass the project whose row you are filling: the same name can carry a different id under another project.

A project that offers no task in the current week fails with a usage error naming the project and the week, instead of printing an empty table.

### `vacations list`

Lists the vacations of the signed-in employee that overlap a date range, sorted by start date. Cancelled requests are omitted. By default the range starts today and has no end, so the list shows what is upcoming. `--from` and `--to` set the first and last day. An absence that crosses a bound, such as one from 26 December to 1 January, is listed in full.

```bash
netsuite-cli vacations list
```

```text
Type            Start       End         Status    Days  Id
Bank Holiday    2026-12-25  2026-12-25  Approved        80001
Annual Leave    2026-12-28  2026-12-31  Approved  4     80002
```

```bash
netsuite-cli vacations list --from 2026-06-01 --to 2026-08-31
netsuite-cli --json vacations list
```

```json
[
	{
		"id": "80002",
		"typeId": "84",
		"typeLabel": "Annual Leave",
		"startDate": "2026-12-28",
		"endDate": "2026-12-31",
		"statusId": "1",
		"statusLabel": "Approved",
		"days": "4",
		"hours": "32"
	}
]
```

### `vacations balance`

Shows the annual leave of one leave year for the signed-in employee, counted the way the NetSuite time-off dashboard counts it so the two agree. `--year` defaults to the current year.

- **Entitlement** is the Total Entitlement NetSuite stores for the year: contractual days plus carry-forward.
- **Booked** is approved Annual Leave, including requests awaiting cancellation. **Pending** is Annual Leave awaiting approval. Each absence counts as its recorded hours divided by 8, in every leave year it overlaps, so a closure from 26 December to 1 January counts in both years.
- **Remaining** is the entitlement minus booked and pending.
- **Not counted** lists booked or pending absences with no recorded hours. NetSuite counts them as zero, so report them to HR.
- Adjustments in days that are valid during the year, such as `Rol (IT)`, are separate balances and are not part of the remaining days. Adjustments in hours are left out.

```bash
netsuite-cli vacations balance --year 2026
```

```text
Annual leave 2026-01-01 → 2026-12-31
Item             Days  Note
Contractual      24
Carried forward  4
Entitlement      28
Booked           27    approved annual leave
Pending          0     awaiting approval
Remaining        1
Not counted      4     2026-12-28 → 2026-12-31 has no recorded hours (id 80004)
Rol (IT)         2.6   separate balance 2026-06-26 → 2027-06-30
```

### `vacations report`

Shows every leave pot of the signed-in employee, not only the annual leave: the figures of the CloudTamers **Leave Report** page, read without a browser. `--date` is the report date and defaults to today; a date in another year shows the pots of that year.

- **Entitlement** is the whole entitlement of the period and includes the days **brought forward**.
- **Taken** is leave before the report date, **Booked** leave on or after it.
- **Available** is what remains at the end of the period. **To date** is what remains of the entitlement accrued by the report date, so it grows during the year and equals Available on the last day.
- A `Unit` column appears when a pot is counted in hours.

```bash
netsuite-cli vacations report --date 2026-12-04
```

```text
Leave report as of 2026-12-04
Pot                Period                   Entitlement  Brought fwd  Taken  Booked  Available  To date
Annual Leave       2026-01-01 → 2026-12-31  28           4            15     5       8          5.9
Ex-Festivita (IT)  2026-01-01 → 2026-12-31  4            0            1.5    0       2.5        2.2
Training Leave     2026-01-01 → 2026-12-31  5            0            0      0       5          5
```

`--json` prints `{ date, pots }`, each pot with `name`, `kind` (`annual` or `advanced`), `periodStart`, `periodEnd`, `unit`, `entitlement`, `broughtForward`, `taken`, `booked`, `available`, `availableToDate` and `entitlementToDate`.

The report and `vacations balance` count differently and can disagree on annual leave: the balance mirrors the time-off dashboard (recorded hours divided by 8, approved and pending apart), the report mirrors the Leave Report page.

Every `vacations` command relies on the records of the CloudTamers HR bundle. `vacations report` relies on its backend as well, the one behind the Leave Report page, which is not a documented NetSuite API and can change with an update of the bundle. The command fails with a message when the bundle is not installed or when the answer misses a figure; it never prints a partial table.

### `vacations create`

Files a real approval request for a date range. `--start` and `--type` are required; `--end` defaults to `--start`. The leave type is matched by substring, ignoring case and accents, against `Adoptive Leave`, `Annual Leave`, `Bank Holiday`, `Jury Service`, `Long Service Leave`, `Marriage Leave`, `Maternity`, `Parental Leave`, `Paternity`, `Sabbatical Paid`, `Sick Leave`, `Special Leave`, `Training`, `Unpaid Leave`, `Open Source Leave`, `Compassionate Leave`, `Conference Allowance Days`, `Event Leave`, `Study Leave`, `Carers Leave`, `Ex-Festività (IT)`, `Rol (IT)` and `Sabbatical Unpaid`. A number is taken as the leave type id, so a type missing from this list can still be filed (`--type 251`). The reference defaults to the type and the dates.

```bash
netsuite-cli vacations create --start 2027-01-11 --end 2027-01-15 --type "Annual Leave" --memo "Family holiday"
```

```text
Created Annual Leave 2027-01-11 → 2027-01-15 (id 80003)
```

The new request is created with status `Approval Requested`. Use `--reference "…"` to set its name explicitly.

`--half start` makes the first day a half day, `--half end` the last one and `--half both` both days; on a single day any of them files one half day. NetSuite does not record whether it is the morning or the afternoon.

```bash
netsuite-cli vacations create --start 2027-03-30 --type "Ex-Festività" --half start
```

```text
Created Ex-Festività (IT) 2027-03-30 (half day) (id 80004), 0.5 days
```

After filing a half day the CLI reads the request back and prints the days NetSuite counted, when it has counted them. When NetSuite stored the request differently, the command fails with exit code 2 and names the id: the request exists and the approver was notified, so it has to be fixed in NetSuite.

### `vacations cancel`

Cancels one absence of the signed-in employee. `--id` is required and takes the id that `vacations list` prints.

```bash
netsuite-cli vacations cancel --id 80003
```

```text
Cancelled Annual Leave 2027-01-11 → 2027-01-15 (id 80003)
```

The command presses the cancel button that NetSuite shows on the absence page, so the absence goes through the same approval workflow as a cancel in the web UI, then reads the status back:

- A request still `Approval Requested` becomes `Cancelled`.
- An `Approved` absence becomes `Cancel Requested` and goes back to the approver, who must confirm it: `Asked to cancel … (id 80002): Cancel Requested, the approver must confirm`.
- An absence that is already `Cancelled` or `Cancel Requested` is left alone and printed as `Already cancelled: …` or `Already asked to cancel: …`.

A rejected request and a company `Bank Holiday` are refused. `--dry-run` prints the button it would press (`Would press "Cancel Request" on … , now Approved`) and changes nothing. When the page offers no cancel button, or the status has not changed after the press, the command fails with exit 2 and names the absence; check it in the NetSuite web UI.

### `timesheet list`

Lists every row of one week with the name of its project and task, ordered by date, then the total of the week. `--week` takes the Monday of the week and defaults to the current week.

```bash
netsuite-cli timesheet list --week 2026-11-09
```

```text
Date        Project         Task                   Hours  Memo
2026-11-09  Acme Platform   Task 2                 7:30   WebPortal
2026-11-10  Internal Tools  Internal Project Task  2:00   Incident review
14:30 in the week of 2026-11-09, submitted
```

`--json` prints the week with its timesheet id, the submitted flag, the total in minutes and the rows:

```json
{
	"weekStart": "2026-11-09",
	"timesheetId": "826406",
	"submitted": true,
	"totalMinutes": 870,
	"entries": [
		{
			"id": "70001",
			"date": "2026-11-09",
			"projectName": "Acme Platform",
			"taskName": "Task 2",
			"hours": "7:30",
			"memo": "WebPortal"
		}
	]
}
```

The names come from the timesheet page of the week, so a listing takes a few more requests than a bare query. A project or task the page does not offer is printed as its id.

### `timesheet fill`

Fills one project and task for a whole week. `--project`, `--task` and `--hours` are required. With no `--week`, the current week is used.

```bash
netsuite-cli timesheet fill --week 2026-11-09 --project acme --task development --hours 8
```

```text
Wrote 5 created, 0 replaced, 0 removed, 40:00 in the week of 2026-11-09
```

Hours are per day and accept decimals or `H:MM`. The default days are Monday to Friday; `--days` takes a comma-separated list such as `mon,tue,wed`. `--memo` defaults to the task name, and `--activity` defaults to `Solution Delivery` (id 71).

The CLI does not set the Billable field of the entries it creates. NetSuite then applies its own value for the project and task, the same one its time entry form starts with, so an entry from the CLI matches one typed on the timesheet page. `--kind billable` or `--kind non-billable` sets the field instead, and the result line then ends with that kind. NetSuite refuses `--kind billable` on a task that does not allow billable time.

Print the plan without writing:

```bash
netsuite-cli timesheet fill --week 2026-11-09 --project acme --task development --hours 7:30 --days mon,wed,fri --dry-run
```

Update a week that already contains hours for this project:

```bash
netsuite-cli timesheet fill --week 2026-11-09 --project acme --task development --hours 8 --memo "Acme platform" --force
```

### `timesheet add`

Adds a single row to the week of the given date, for example an extra project on one day.

```bash
netsuite-cli timesheet add --date 2026-11-12 --project internal --task support --hours 2 --memo "Incident review"
```

```text
Wrote 1 created, 0 replaced, 0 removed, 42:00 in the week of 2026-11-09
```

If a row for the same date, project and task already exists with different hours or memo, it is replaced. Other rows are left alone. `--kind` works as it does for `timesheet fill`.

### `timesheet submit`

Submits one week of the timesheet for approval, whatever wrote its entries. `--week` takes the Monday of the week and defaults to the current week. It refuses a week with no entries and a week with an entry that has no memo, because NetSuite rejects those. Approved entries are the exception: NetSuite pre-fills approved leave and bank holidays as approved entries without a memo, and accepts the week with them. A week that is already submitted is reported and left alone, so running the command twice is safe.

```bash
netsuite-cli timesheet submit --week 2026-11-23
```

```text
Submitted 40:00 in the week of 2026-11-23
```

### `timesheet retract`

Retracts one week of the timesheet so its hours can be filled again, which is what a month-end timesheet needs when it is submitted mid-week and completed for the rest of the month. `--week` takes the Monday of the week and defaults to the current week. A week that is not submitted is reported and left alone, so running the command twice is safe. The retracted week keeps its entries, so filling it again takes `--force`.

```bash
netsuite-cli timesheet retract --week 2026-11-23
```

```text
Retracted 40:00 in the week of 2026-11-23
```

NetSuite retracts a timesheet only while its hours are pending approval. Once they are approved the week is reopened by the approver who rejects it, and the command exits 2 with the reason NetSuite returns instead of forcing anything.

### `profile export`

Packs the shared Chrome profile, the cached session and the identity provider cookies into a `tar.gz` archive, so a sign-in that happened on one machine can be reused on another. The path is the archive to write.

```bash
netsuite-cli profile export ~/netsuite-profile.tar.gz
```

```text
Exported the browser profile to /home/user/netsuite-profile.tar.gz (28457344 bytes)
```

The archive holds the live session cookie, so it is written readable only by you (mode 600) and has to be moved like a credential. The throwaway Chrome caches are left out of it.

The Chrome profile keeps its cookies encrypted with the key store of the machine that wrote it, so the profile alone only signs in on a machine with the same key store. On Linux the browser runs with `--password-store=basic`, so the profile needs no desktop keyring and also signs in on another Linux machine; macOS and Windows ignore that switch and keep the key store of the machine. The identity provider cookies are captured as plain values while signing in and travel in `login-cookies.json`, which the import replays into the browser, so the sign-in keeps working on another machine and on another operating system: the Chrome of the importing machine re-encrypts them with its own key store. A machine that signed in before this file existed exports the profile without it, and the identity provider asks for the account once after the import.

The browser runs with Device Bound Session Credentials disabled, so the identity provider session is not bound to a hardware key of the machine. A profile whose session was bound before that change still fails on another machine: run `netsuite-cli --clear` and `netsuite-cli login <url>` once on the exporting machine, then export again. The identity provider can still revoke a session it sees on a new device, and a Google Workspace administrator can enforce binding; then each machine needs its own `netsuite-cli login`.

### `profile import`

Restores an archive exported by `profile export` into `~/.cache/netsuite-cli`, so the next command signs in without asking you to sign in again. The path is the archive to read.

```bash
netsuite-cli profile import ~/netsuite-profile.tar.gz
```

```text
Imported the browser profile into /home/user/.cache/netsuite-cli/browser-profile and the cached session and the login cookies
```

An archive that was not produced by this CLI is refused. A profile that is already on the machine is kept unless `--force` is given.

## Invariants

- `--week` must be the Monday of the week, in `YYYY-MM-DD`. The current week is the default.
- A missing timesheet record means the week is wrong or has not been created. NetSuite pre-creates the weekly timesheet records; the CLI never creates one and fails with `No timesheet exists for the week starting …`. Weeks in a closed accounting period cannot be written to either.
- `--project` and `--task` are matched case-insensitively by substring on their names. A name that matches several candidates fails and lists them, so use a longer, more specific name. An unknown name fails and suggests the closest candidates.
- `timesheet fill` writes one project and task per run. Rows of other projects and tasks are left untouched; rows of the selected project and task on days outside `--days` are removed.
- `--dry-run` prints the plan and writes nothing.
- `timesheet fill` and `timesheet add` leave the Billable field to NetSuite unless `--kind` is given. It applies to the entries a run creates: an entry that is already there keeps its value.
- `timesheet fill` refuses to change or remove existing hours unless `--force` is given; nothing is written in that case.
- Weeks with approved time entries cannot be changed, even with `--force`.
- `timesheet submit` requires a memo on every entry of the week that is not already approved before NetSuite accepts the submission; approved leave and bank holidays need none. `timesheet fill` and `timesheet add` store the task name as the memo unless `--memo` is given, and refuse an empty `--memo`.
- `vacations create` files a real approval request and refuses to create a range that overlaps any existing non-cancelled vacation of the employee. An end date before the start date is rejected.
- `--json` must be a global flag, before the resource. Commands print a JSON array or object instead of a table or a sentence.
- `--clear` stands alone: it removes the cache and exits, and cannot be combined with a command.
- `login` signs in through the browser and stores the sign-in page in the cache; later sign-ins reuse it, so the URL is only passed the first time and after `--clear`.
- `profile export` and `profile import` move the browser profile, the cached session and the login cookies. The archive holds a live session cookie and the live identity provider cookies, so it is written mode 600 and has to be moved like a credential.
- The login cookies are captured while signing in, so they hold the state of that sign-in: re-run `netsuite-cli login <url>` before exporting when the identity provider changed the session since.
- Both profile verbs refuse to run while a Chrome window holds the profile, and `profile import` refuses to replace a profile that is already on the machine unless `--force` is given.

Errors are written to stderr as `netsuite-cli: …`. A usage error exits with status 1, and a NetSuite or session failure exits with status 2.
