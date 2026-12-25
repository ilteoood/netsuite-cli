import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildProgram, errorReport, handlers } from "../bin/netsuite-cli.mjs";
import { NetsuiteError, UsageError } from "../src/errors.mjs";
import {
	absenceRangeOf,
	balanceLines,
	cancelLine,
	halfDaysOf,
	potColumns,
	TEAM_VACATION_COLUMNS,
	weekDaysOf,
} from "../src/render.mjs";

const binary = fileURLToPath(new URL("../bin/netsuite-cli.mjs", import.meta.url));
const run = (...argv) => spawnSync(process.execPath, [binary, ...argv], { encoding: "utf8" });
// os.homedir() reads HOME on posix and USERPROFILE on win32, so both point at the temporary home
const isolatedHome = (home) => ({ ...process.env, HOME: home, USERPROFILE: home });
const parse = async (argv) => {
	const dispatched = [];
	const program = buildProgram(async (command) => {
		dispatched.push(command);
	});
	await program.parseAsync(argv, { from: "user" });
	return dispatched;
};

test("the parser reads the globals before the resource and the flags after the verb", async () => {
	const [command] = await parse([
		"--json",
		"--cookie-file",
		"/tmp/cookie.txt",
		"timesheet",
		"fill",
		"--project",
		"Acme Platform",
		"--task",
		"WebPortal",
		"--hours",
		"8",
	]);

	assert.deepStrictEqual(
		{ globals: command.globals, flags: command.flags, key: command.key },
		{
			globals: { cookieFile: "/tmp/cookie.txt", json: true },
			flags: { project: "Acme Platform", task: "WebPortal", hours: "8" },
			key: "timesheet fill",
		},
	);
});

test("the parser sends the project of the tasks list", async () => {
	const [command] = await parse(["tasks", "list", "--project", "Acme Platform"]);

	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "tasks list", flags: { project: "Acme Platform" } },
	);
});

test("the parser defaults the globals and leaves the flags out", async () => {
	const [command] = await parse(["projects", "list"]);

	assert.deepStrictEqual(
		{ globals: command.globals, flags: command.flags },
		{ globals: { cookieFile: null, json: false }, flags: {} },
	);
});

test("the parser sends the week of the timesheet list and leaves it to the command when absent", async () => {
	const [[chosen], [current]] = await Promise.all([
		parse(["timesheet", "list", "--week", "2026-11-09"]),
		parse(["timesheet", "list"]),
	]);

	assert.deepStrictEqual(
		[
			{ key: chosen.key, flags: chosen.flags },
			{ key: current.key, flags: current.flags },
		],
		[
			{ key: "timesheet list", flags: { week: "2026-11-09" } },
			{ key: "timesheet list", flags: {} },
		],
	);
});

test("the parser accepts --flag=value", async () => {
	const [command] = await parse(["--cookie-file=/tmp/cookie.txt", "vacations", "list"]);
	assert.strictEqual(command.globals.cookieFile, "/tmp/cookie.txt");
});

test("the parser reads a flag value as a value and not as a global flag", async () => {
	const [command] = await parse([
		"vacations",
		"create",
		"--start",
		"2027-04-14",
		"--type",
		"Annual Leave",
		"--memo=--json",
	]);
	assert.strictEqual(command.flags.memo, "--json");
});

test("the parser keeps the boolean flags out until they are given", async () => {
	const [without] = await parse(["timesheet", "fill", "--project", "Acme", "--task", "Web", "--hours", "8"]);
	const [given] = await parse(["timesheet", "fill", "--project", "Acme", "--task", "Web", "--hours", "8", "--dry-run"]);

	assert.deepStrictEqual(
		{ without: without.flags.dryRun, given: given.flags.dryRun },
		{ without: undefined, given: true },
	);
});

test("errorReport maps UsageError to exit 1 and everything else to exit 2", () => {
	assert.deepStrictEqual(
		{
			usage: errorReport(new UsageError("bad flag")),
			netsuite: errorReport(
				new NetsuiteError("NetSuite refused the write", {
					status: 403,
					detail: "Permission Violation",
				}),
			),
			error: errorReport(new Error("boom")),
			text: errorReport("boom"),
		},
		{
			usage: { exitCode: 1, message: "bad flag" },
			netsuite: { exitCode: 2, message: "NetSuite refused the write: Permission Violation" },
			error: { exitCode: 2, message: "boom" },
			text: { exitCode: 2, message: "boom" },
		},
	);
});

test("the binary prints the usage on --help and exits 0", () => {
	const result = run("--help");

	assert.deepStrictEqual(
		{
			status: result.status,
			printsTheUsage: result.stdout.startsWith("Usage: netsuite-cli "),
			stderr: result.stderr,
		},
		{ status: 0, printsTheUsage: true, stderr: "" },
	);
});

test("the binary lists the resources and the global flags on the root help", () => {
	const result = run("--help");

	assert.deepStrictEqual(
		{
			resources: ["projects", "vacations", "timesheet", "profile"].filter((resource) =>
				result.stdout.includes(resource),
			),
			printsTheLoginUsage: result.stdout.includes("       netsuite-cli login [url]"),
			hasNoLoginUrlFlag: !result.stdout.includes("--login-url"),
			hasTheCookieFileFlag: result.stdout.includes("--cookie-file <path>"),
			hasTheJsonFlag: result.stdout.includes("--json"),
			hasTheClearFlag: result.stdout.includes("--clear"),
		},
		{
			resources: ["projects", "vacations", "timesheet", "profile"],
			printsTheLoginUsage: true,
			hasNoLoginUrlFlag: true,
			hasTheCookieFileFlag: true,
			hasTheJsonFlag: true,
			hasTheClearFlag: true,
		},
	);
});

test("the binary prints the flags of one verb and no flag of another", () => {
	const result = run("timesheet", "fill", "--help");

	assert.deepStrictEqual(
		{
			status: result.status,
			printsTheUsage: result.stdout.includes("Usage: netsuite-cli timesheet fill"),
			hasTheDryRunFlag: result.stdout.includes("--dry-run"),
			hasNoStartFlag: !result.stdout.includes("--start"),
			printsTheGlobalNote: result.stdout.includes("Global flags go before the resource: --cookie-file, --json."),
		},
		{
			status: 0,
			printsTheUsage: true,
			hasTheDryRunFlag: true,
			hasNoStartFlag: true,
			printsTheGlobalNote: true,
		},
	);
});

test("the binary prints a prefixed error line and exits 1 on an unknown verb", () => {
	const result = run("timesheet", "show");

	assert.deepStrictEqual(
		{ status: result.status, stdout: result.stdout, stderr: result.stderr },
		{
			status: 1,
			stdout: "",
			stderr: "netsuite-cli: unknown command 'show'\n",
		},
	);
});

test("the binary names the available resources when the resource is unknown", () => {
	const result = run("time", "fill");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr:
				'netsuite-cli: unknown resource "time"; available: login, projects, tasks, vacations, timesheet, profile\n',
		},
	);
});

test("the binary prints the help of a resource and exits 1 when the verb is missing", () => {
	const result = run("vacations");

	assert.deepStrictEqual(
		{
			status: result.status,
			stdout: result.stdout,
			printsTheUsage: result.stderr.startsWith("Usage: netsuite-cli vacations"),
		},
		{ status: 1, stdout: "", printsTheUsage: true },
	);
});

test("the binary rejects a global flag after the resource", () => {
	const result = run("timesheet", "fill", "--json", "--project", "Acme", "--task", "Web", "--hours", "8");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: unknown option '--json'\n" },
	);
});

test("the binary rejects a global flag before the verb", () => {
	const result = run("timesheet", "--cookie-file", "c.txt", "fill");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: unknown option '--cookie-file'\n" },
	);
});

test("the binary rejects a missing resource", () => {
	const result = run();

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr: 'netsuite-cli: missing the resource; run "netsuite-cli --help" for the command list\n',
		},
	);
});

test("the binary rejects an unknown flag", () => {
	const result = run("--verbose", "projects", "list");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: unknown option '--verbose'\n" },
	);
});

test("the binary rejects a flag of another verb", () => {
	const result = run("projects", "list", "--week", "2026-11-16");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: unknown option '--week'\n" },
	);
});

test("the binary rejects an unexpected argument after the verb", () => {
	const result = run("projects", "list", "extra");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr: "netsuite-cli: too many arguments for 'list'. Expected 0 arguments but got 1: extra.\n",
		},
	);
});

test("the binary prefixes a missing option value and exits 1", () => {
	const result = run("--cookie-file");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: option '--cookie-file <path>' argument missing\n" },
	);
});

test("the parser sends login with its url and without one", async () => {
	const [withUrl] = await parse(["login", "https://example.test/sso"]);
	const [withoutUrl] = await parse(["login"]);

	assert.deepStrictEqual(
		{
			withUrl: { key: withUrl.key, flags: withUrl.flags },
			withoutUrl: { key: withoutUrl.key, flags: withoutUrl.flags },
		},
		{
			withUrl: { key: "login", flags: { url: "https://example.test/sso" } },
			withoutUrl: { key: "login", flags: { url: null } },
		},
	);
});

test("the login command asks for a browser window", async () => {
	const signIns = [];
	await handlers.login({
		globals: { cookieFile: null, json: true },
		flags: { url: "https://example.test/sso" },
		signIn: async (options) => {
			signIns.push(options);
			return { account: "1234567" };
		},
	});

	assert.deepStrictEqual(signIns, [{ loginUrl: "https://example.test/sso", headless: false }]);
});

test("the binary rejects a login url that is not an https page", () => {
	const result = run("login", "http://example.test/sso");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr: 'netsuite-cli: login takes the NetSuite sign-in page as an https URL, not "http://example.test/sso"\n',
		},
	);
});

test("the binary refuses to combine login with a cookie file", () => {
	const result = run("--cookie-file", "/tmp/cookie.txt", "login", "https://example.test/sso");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr: 'netsuite-cli: "login" signs in through the browser, so it cannot be combined with "--cookie-file"\n',
		},
	);
});

test("the binary asks for the login url when none is stored", () => {
	const home = mkdtempSync(join(tmpdir(), "netsuite-login-"));
	const result = spawnSync(process.execPath, [binary, "login"], {
		encoding: "utf8",
		env: isolatedHome(home),
	});

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{
			status: 1,
			stderr: 'netsuite-cli: login has no stored sign-in page yet; pass it: "netsuite-cli login <url>"\n',
		},
	);
});

test("the binary names the missing required flag of a verb", () => {
	const result = run("vacations", "create", "--start", "2027-04-14");

	assert.deepStrictEqual(
		{ status: result.status, stderr: result.stderr },
		{ status: 1, stderr: "netsuite-cli: required option '--type <name>' not specified\n" },
	);
});

test("the binary removes the cache directory on --clear", () => {
	const home = mkdtempSync(join(tmpdir(), "netsuite-clear-"));
	mkdirSync(join(home, ".cache", "netsuite-cli", "browser-profile"), { recursive: true });
	mkdirSync(join(home, ".cache", "other-app"), { recursive: true });

	const result = spawnSync(process.execPath, [binary, "--clear"], {
		encoding: "utf8",
		env: isolatedHome(home),
	});

	assert.deepStrictEqual(
		{
			status: result.status,
			stdout: result.stdout,
			removedTheCache: existsSync(join(home, ".cache", "netsuite-cli")),
			keptTheOtherApp: existsSync(join(home, ".cache", "other-app")),
		},
		{
			status: 0,
			stdout: `Removed ${join(home, ".cache", "netsuite-cli")} and its contents (browser profile, cached session, login cookies and login page)\n`,
			removedTheCache: false,
			keptTheOtherApp: true,
		},
	);
});

test("the binary prints the removal as JSON with --clear --json", () => {
	const home = mkdtempSync(join(tmpdir(), "netsuite-clear-"));
	mkdirSync(join(home, ".cache", "netsuite-cli"), { recursive: true });

	const result = spawnSync(process.execPath, [binary, "--clear", "--json"], {
		encoding: "utf8",
		env: isolatedHome(home),
	});

	assert.deepStrictEqual(
		{ status: result.status, printed: JSON.parse(result.stdout) },
		{
			status: 0,
			printed: { removed: true, directory: join(home, ".cache", "netsuite-cli") },
		},
	);
});

test("the binary rejects --clear combined with a command and exits 1", () => {
	const rejected = [];

	for (const argv of [
		["--clear", "projects"],
		["--clear", "projects", "list"],
		["projects", "list", "--clear"],
	]) {
		const result = run(...argv);
		rejected.push({ status: result.status, stdout: result.stdout, stderr: result.stderr });
	}

	assert.deepStrictEqual(rejected, [
		{
			status: 1,
			stdout: "",
			stderr: 'netsuite-cli: "--clear" cannot be combined with a command\n',
		},
		{
			status: 1,
			stdout: "",
			stderr: 'netsuite-cli: "--clear" cannot be combined with a command\n',
		},
		{
			status: 1,
			stdout: "",
			stderr: 'netsuite-cli: "--clear" cannot be combined with a command\n',
		},
	]);
});

test("the binary refuses a --clear typed between the resource and the verb", () => {
	const result = run("projects", "--clear", "list");

	assert.deepStrictEqual(
		{ status: result.status, stdout: result.stdout, stderr: result.stderr },
		{ status: 1, stdout: "", stderr: "netsuite-cli: unknown option '--clear'\n" },
	);
});

test("weekDaysOf turns day names into the dates of the week, defaulting to the working week", async () => {
	assert.deepStrictEqual(
		{
			workingWeek: weekDaysOf("2026-11-09"),
			chosen: weekDaysOf("2026-11-09", "WED, sat"),
		},
		{
			workingWeek: ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"],
			chosen: ["2026-11-11", "2026-11-14"],
		},
	);
	assert.throws(() => weekDaysOf("2026-11-09", "mon,funday"), UsageError);
});

test("the binary runs when it is started through a symlink, as npm and npx do", () => {
	const directory = mkdtempSync(join(tmpdir(), "netsuite-cli-bin-"));
	const link = join(directory, "netsuite-cli");
	symlinkSync(binary, link);
	const result = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" });

	assert.deepStrictEqual(
		{
			status: result.status,
			printsTheUsage: result.stdout.startsWith("Usage: netsuite-cli"),
		},
		{ status: 0, printsTheUsage: true },
	);
});

test("the parser sends the week of timesheet submit", async () => {
	const [command] = await parse(["timesheet", "submit", "--week", "2026-11-23"]);
	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "timesheet submit", flags: { week: "2026-11-23" } },
	);
});

test("the parser sends the week of timesheet retract", async () => {
	const [command] = await parse(["timesheet", "retract", "--week", "2026-11-23"]);
	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "timesheet retract", flags: { week: "2026-11-23" } },
	);
});

test("absenceRangeOf starts the range today and leaves it open unless told otherwise", () => {
	const today = "2026-11-27";
	assert.deepStrictEqual(
		[
			absenceRangeOf({ from: "2026-03-01", to: "2026-03-31" }, today),
			absenceRangeOf({ to: "2027-01-31" }, today),
			absenceRangeOf({ from: "2026-01-01" }, today),
			absenceRangeOf({}, today),
		],
		[
			{ from: "2026-03-01", to: "2026-03-31" },
			{ from: "2026-11-27", to: "2027-01-31" },
			{ from: "2026-01-01", to: null },
			{ from: "2026-11-27", to: null },
		],
	);
});

test("absenceRangeOf refuses a malformed date and an inverted range", () => {
	for (const [flags, fragment] of [
		[{ from: "2026-03-01", to: "2026-02-01" }, "is before --from 2026-03-01"],
		[{ to: "2026-06-30" }, "is before today, where the range starts by default; add --from"],
		[{ from: "1/3/2026" }, "--from takes a date"],
	]) {
		assert.throws(
			() => absenceRangeOf(flags, "2026-11-27"),
			(error) => error instanceof UsageError && error.message.includes(fragment),
		);
	}
});

test("the parser sends the range flags of vacations list", async () => {
	const [command] = await parse(["vacations", "list", "--from", "2026-01-01", "--to", "2026-12-31"]);
	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "vacations list", flags: { from: "2026-01-01", to: "2026-12-31" } },
	);
});

test("the parser sends the team flag of vacations list", async () => {
	const [command] = await parse(["vacations", "list", "--team"]);
	assert.deepStrictEqual({ key: command.key, flags: command.flags }, { key: "vacations list", flags: { team: true } });
});

test("the team table names the employee and shows the leave type", () => {
	assert.deepStrictEqual(
		TEAM_VACATION_COLUMNS.map(({ header }) => header),
		["Employee", "Type", "Start", "End", "Status", "Days"],
	);
});

test("vacations list --team reads the other employees and never the signed-in one", async (t) => {
	const lines = [];
	t.mock.method(process.stdout, "write", (line) => lines.push(line));
	const queries = [];
	const client = { suiteql: async (query) => queries.push(query) && [] };
	try {
		await handlers["vacations list"]({ client, globals: { json: true }, flags: { team: true } });
	} finally {
		t.mock.restoreAll();
	}
	assert.deepStrictEqual(
		{
			queries: queries.length,
			leavesMeOut: queries[0].includes("NOT IN (BUILTIN.NAMED_GROUP('employee', 'me'))"),
			printed: lines.join(""),
		},
		{ queries: 1, leavesMeOut: true, printed: "[]\n" },
	);
});

test("vacations balance refuses a year that is not YYYY before reading NetSuite", async () => {
	const queries = [];
	const client = { suiteql: async (query) => queries.push(query) && [] };

	await assert.rejects(
		handlers["vacations balance"]({ client, globals: {}, flags: { year: "26" } }),
		(error) => error instanceof UsageError && error.message.includes('--year takes a year as YYYY, not "26"'),
	);
	assert.deepStrictEqual(queries, []);
});

test("balanceLines lists the uncounted absences and the adjustments after the remaining days", () => {
	const lines = balanceLines({
		contractual: 24,
		carriedForward: 4,
		entitlement: 28,
		adjustments: [{ type: "Rol (IT)", days: 2.6, effectiveFrom: "2026-06-26", effectiveUntil: null }],
		booked: 28,
		pending: 0,
		remaining: 0,
		unrecorded: [{ id: "80004", startDate: "2026-12-28", endDate: "2026-12-31", days: 4 }],
	});
	assert.deepStrictEqual(
		lines.map((line) => [line.item, String(line.days)]),
		[
			["Contractual", "24"],
			["Carried forward", "4"],
			["Entitlement", "28"],
			["Booked", "28"],
			["Pending", "0"],
			["Remaining", "0"],
			["Not counted", "4"],
			["Rol (IT)", "2.6"],
		],
	);
	assert.deepStrictEqual(
		[lines[6].note, lines[7].note],
		["2026-12-28 → 2026-12-31 has no recorded hours (id 80004)", "separate balance 2026-06-26 → open"],
	);
});

const absencePath = "/services/rest/record/v1/customrecord_ct_hr_extendedtimeentry";

const createVacation = async (t, type, flags = {}, stored = {}) => {
	const posts = [];
	const lines = [];
	t.mock.method(process.stdout, "write", (line) => lines.push(line) > 0);
	const client = {
		suiteql: async (query) => (query.includes("FROM timesheet") ? [{ employee: "4242" }] : []),
		requestRaw: async (path, options) => {
			posts.push({ path, ...options });
			return { status: 204, headers: new Headers({ location: `${absencePath}/9001` }), body: null };
		},
		request: async () => ({ ...posts[0].body, ...stored }),
	};
	await handlers["vacations create"]({
		client,
		globals: {},
		flags: { start: "2027-03-30", end: "2027-04-02", type, ...flags },
	});
	t.mock.restoreAll();
	return posts.map(({ body }) => ({
		typeId: body.custrecord_ct_hr_ext_leaveabsencetype.id,
		name: body.name,
		printed: lines.join(""),
	}));
};

test("vacations create files Ex-Festività by name without the accent", async (t) => {
	assert.deepStrictEqual(await createVacation(t, "ex-festivita"), [
		{
			typeId: "251",
			name: "Ex-Festività (IT) 2027-03-30 → 2027-04-02",
			printed: "Created Ex-Festività (IT) 2027-03-30 → 2027-04-02 (id 9001)\n",
		},
	]);
});

test("vacations create files a leave type by id, also one the label table does not hold", async (t) => {
	assert.deepStrictEqual(
		[await createVacation(t, "251"), await createVacation(t, "999")],
		[
			[
				{
					typeId: "251",
					name: "Ex-Festività (IT) 2027-03-30 → 2027-04-02",
					printed: "Created Ex-Festività (IT) 2027-03-30 → 2027-04-02 (id 9001)\n",
				},
			],
			[
				{
					typeId: "999",
					name: "999 2027-03-30 → 2027-04-02",
					printed: "Created 999 2027-03-30 → 2027-04-02 (id 9001)\n",
				},
			],
		],
	);
});

const reportAnswer = () => readFileSync(new URL("./fixtures/leave-report.json", import.meta.url), "utf8");

const leaveReport = async (t, { json = false, date = "2026-12-04" } = {}) => {
	const lines = [];
	const posts = [];
	t.mock.method(process.stdout, "write", (line) => lines.push(line) > 0);
	const client = {
		suiteql: async () => [{ employee: "4242" }],
		form: async (_path, fields) => {
			posts.push(fields);
			if (fields.jrmethod) return JSON.stringify({ result: "/app/site/hosting/scriptlet.nl?script=491&deploy=1" });
			return posts.length === 2
				? JSON.stringify({ error: true, errMessage: `Invalid date value ${date} (must match d/M/yy)` })
				: reportAnswer();
		},
	};
	try {
		await handlers["vacations report"]({ client, globals: { json }, flags: { date } });
	} finally {
		t.mock.restoreAll();
	}
	return { printed: lines.join(""), posts };
};

test("the parser sends the date flag of vacations report", async () => {
	const [command] = await parse(["vacations", "report", "--date", "2026-12-31"]);
	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "vacations report", flags: { date: "2026-12-31" } },
	);
});

test("vacations report prints one row per pot under the report date", async (t) => {
	const { printed } = await leaveReport(t);
	assert.deepStrictEqual(printed.split("\n"), [
		"Leave report as of 2026-12-04",
		"Pot                Period                   Entitlement  Brought fwd  Taken  Booked  Available  To date",
		"Annual Leave       2026-01-01 → 2026-12-31  28           4            15     5       8          5.9",
		"Ex-Festivita (IT)  2026-01-01 → 2026-12-31  4            0            1.5    0       2.5        2.2",
		"Training Leave     2026-01-01 → 2026-12-31  5            0            0      0       5          5",
		"",
	]);
});

test("vacations report prints the date and the pots as JSON", async (t) => {
	const { printed } = await leaveReport(t, { json: true });
	const report = JSON.parse(printed);
	assert.deepStrictEqual(
		{ date: report.date, pots: report.pots.map((pot) => [pot.name, pot.kind, pot.available, pot.availableToDate]) },
		{
			date: "2026-12-04",
			pots: [
				["Annual Leave", "annual", 8, 5.9],
				["Ex-Festivita (IT)", "advanced", 2.5, 2.2],
				["Training Leave", "advanced", 5, 5],
			],
		},
	);
});

test("vacations report refuses a malformed date", async (t) => {
	await assert.rejects(
		leaveReport(t, { date: "4/12/2026" }),
		(error) =>
			error instanceof UsageError && error.message.includes('--date takes a date as YYYY-MM-DD, not "4/12/2026"'),
	);
});

test("potColumns shows the unit only when a pot is counted in hours", () => {
	const headers = (pots) => potColumns(pots).map((column) => column.header);
	assert.deepStrictEqual(
		[headers([{ unit: "days" }]).includes("Unit"), headers([{ unit: "days" }, { unit: "hours" }]).slice(0, 3)],
		[false, ["Pot", "Period", "Unit"]],
	);
});

test("the parser sends the half day flags of vacations create", async () => {
	const [command] = await parse([
		"vacations",
		"create",
		"--start",
		"2027-03-30",
		"--type",
		"Annual Leave",
		"--half",
		"both",
	]);
	assert.deepStrictEqual(command.flags, {
		start: "2027-03-30",
		type: "Annual Leave",
		half: "both",
	});
});

test("halfDaysOf reads the ends of --half and refuses anything else", () => {
	assert.deepStrictEqual([undefined, "start", "end", "both", " Both "].map(halfDaysOf), [
		{ halfStart: false, halfEnd: false },
		{ halfStart: true, halfEnd: false },
		{ halfStart: false, halfEnd: true },
		{ halfStart: true, halfEnd: true },
		{ halfStart: true, halfEnd: true },
	]);
	for (const value of ["", "middle", "start,end", "end,start", "true", "constructor"]) {
		assert.throws(
			() => halfDaysOf(value),
			(error) => error instanceof UsageError && /--half takes start, end or both/.test(error.message),
		);
	}
});

test("the binary refuses a bad --half or date before it opens a NetSuite session", () => {
	const home = mkdtempSync(join(tmpdir(), "netsuite-cli-half-"));
	const create = (...flags) =>
		spawnSync(
			process.execPath,
			[binary, "vacations", "create", "--start", "2027-03-30", "--type", "annual", ...flags],
			{
				encoding: "utf8",
				env: isolatedHome(home),
				timeout: 15000,
			},
		);
	const results = [create("--half", "morning"), create("--end", "2027-4-2", "--half", "end")].map(
		({ status, stderr }) => ({ status, stderr }),
	);

	assert.deepStrictEqual(
		{ results, cacheCreated: existsSync(join(home, ".cache", "netsuite-cli")) },
		{
			results: [
				{ status: 1, stderr: 'netsuite-cli: --half takes start, end or both, not "morning"\n' },
				{ status: 1, stderr: 'netsuite-cli: --end takes a date as YYYY-MM-DD, not "2027-4-2"\n' },
			],
			cacheCreated: false,
		},
	);
});

test("vacations create refuses an unknown --half value before reading NetSuite", async () => {
	const queries = [];
	const client = { suiteql: async (query) => queries.push(query) && [] };

	await assert.rejects(
		handlers["vacations create"]({
			client,
			globals: {},
			flags: { start: "2027-03-30", type: "annual", half: "morning" },
		}),
		(error) => error instanceof UsageError && error.message === '--half takes start, end or both, not "morning"',
	);
	assert.deepStrictEqual(queries, []);
});

test("vacations create prints the days NetSuite counted for a half day", async (t) => {
	const single = await createVacation(
		t,
		"ex-festivita",
		{ end: undefined, half: "start" },
		{ custrecord_ct_hr_ext_days_dur: 0.5 },
	);
	const zero = await createVacation(t, "annual", { end: undefined, half: "end" }, { custrecord_ct_hr_ext_days_dur: 0 });
	const notCounted = await createVacation(
		t,
		"annual",
		{ end: undefined, half: "end" },
		{ custrecord_ct_hr_ext_days_dur: null },
	);

	assert.deepStrictEqual(
		[single, zero, notCounted].map(([filed]) => filed.printed),
		[
			"Created Ex-Festività (IT) 2027-03-30 (half day) (id 9001), 0.5 days\n",
			"Created Annual Leave 2027-03-30 (half day) (id 9001), 0 days\n",
			"Created Annual Leave 2027-03-30 (half day) (id 9001)\n",
		],
	);
});

test("the parser sends the id and the dry run of vacations cancel", async () => {
	const [command] = await parse(["vacations", "cancel", "--id", "80002", "--dry-run"]);
	assert.deepStrictEqual(
		{ key: command.key, flags: command.flags },
		{ key: "vacations cancel", flags: { id: "80002", dryRun: true } },
	);
});

test("the binary names the missing --id of vacations cancel", () => {
	const result = run("vacations", "cancel");
	assert.deepStrictEqual({ status: result.status, names: /--id <id>/.test(result.stderr) }, { status: 1, names: true });
});

test("cancelLine says what happened to the request", () => {
	const base = { id: "80002", reference: "Annual Leave 2026-12-28 → 2026-12-31", button: "Cancel Request" };
	const cancelled = { ...base, statusId: "5", statusLabel: "Cancelled" };
	const requested = { ...base, statusId: "4", statusLabel: "Cancel Requested" };
	assert.deepStrictEqual(
		[
			cancelLine({ ...cancelled, changed: true }),
			cancelLine({ ...requested, changed: true }),
			cancelLine({ ...cancelled, changed: false }),
			cancelLine({ ...requested, changed: false }),
			cancelLine({ ...base, statusId: "1", statusLabel: "Approved", changed: false, dryRun: true }),
		],
		[
			"Cancelled Annual Leave 2026-12-28 → 2026-12-31 (id 80002)",
			"Asked to cancel Annual Leave 2026-12-28 → 2026-12-31 (id 80002): Cancel Requested, the approver must confirm",
			"Already cancelled: Annual Leave 2026-12-28 → 2026-12-31 (id 80002)",
			"Already asked to cancel: Annual Leave 2026-12-28 → 2026-12-31 (id 80002), Cancel Requested",
			'Would press "Cancel Request" on Annual Leave 2026-12-28 → 2026-12-31 (id 80002), now Approved',
		],
	);
});

test("the binary refuses a non-numeric --id before it opens a NetSuite session", () => {
	const home = mkdtempSync(join(tmpdir(), "netsuite-cli-cancel-"));
	const { status, stderr } = spawnSync(process.execPath, [binary, "vacations", "cancel", "--id", "80002x"], {
		encoding: "utf8",
		env: isolatedHome(home),
		timeout: 15000,
	});

	assert.deepStrictEqual(
		{ status, stderr, cacheCreated: existsSync(join(home, ".cache", "netsuite-cli")) },
		{
			status: 1,
			stderr: 'netsuite-cli: --id takes the numeric id that "vacations list" prints, not "80002x"\n',
			cacheCreated: false,
		},
	);
});
