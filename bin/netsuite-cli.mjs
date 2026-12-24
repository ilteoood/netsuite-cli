#!/usr/bin/env node
import { Command, CommanderError, Option } from "commander";
import { format } from "date-fns/format";
import { parseISO } from "date-fns/parseISO";
import { absenceIdOf, cancelAbsence, createAbsence, listAbsences } from "../src/absences.mjs";
import { clearCache, SESSION_CACHE_PATH } from "../src/cache.mjs";
import { NetsuiteError, UsageError } from "../src/errors.mjs";
import { CANCELLED, resolveActivity, resolveLeaveType } from "../src/labels.mjs";
import { fetchLeaveBalance } from "../src/leave-balance.mjs";
import { fetchLeaveReport } from "../src/leave-report.mjs";
import { formatJson, formatTable } from "../src/output.mjs";
import { exportProfile, importProfile } from "../src/profile.mjs";
import { fetchProjectChoices, resolveChoice, resolveProjectTasks } from "../src/projects.mjs";
import { formatHours, weekDates, weekStartOf } from "../src/schedule.mjs";
import { isNetsuiteLoginUrl, loginThroughBrowser, storedLoginUrl } from "../src/session.mjs";
import { addTimeEntry, fillTimesheet, listTimesheet, retractTimesheet, submitTimesheet } from "../src/timesheet.mjs";

const commands = {
	"projects list": {
		summary: "List the projects available for the timesheet",
		flags: {},
	},
	"tasks list": {
		summary: "List the tasks one project offers to the timesheet",
		flags: {
			project: { type: "string", value: "<name>", required: true, description: "Project name" },
		},
	},
	"vacations list": {
		summary: "List the vacations of a date range (default: upcoming)",
		flags: {
			from: { type: "string", value: "<date>", description: "First day of the range, YYYY-MM-DD (default: today)" },
			to: { type: "string", value: "<date>", description: "Last day of the range, YYYY-MM-DD (default: none)" },
		},
	},
	"vacations balance": {
		summary: "Show the annual leave allowance, the days booked and the days remaining",
		flags: {
			year: { type: "string", value: "<year>", description: "Leave year, YYYY (default: current year)" },
		},
	},
	"vacations report": {
		summary: "Show every leave pot of the Leave Report (reads the CloudTamers backend)",
		flags: {
			date: { type: "string", value: "<date>", description: "Report date, YYYY-MM-DD (default: today)" },
		},
	},
	"vacations create": {
		summary: "Create a vacation request",
		flags: {
			start: { type: "string", value: "<date>", required: true, description: "First day, YYYY-MM-DD" },
			end: { type: "string", value: "<date>", description: "Last day, YYYY-MM-DD (default: --start)" },
			type: {
				type: "string",
				value: "<name>",
				required: true,
				description: "Leave type name or id, e.g. Annual Leave",
			},
			half: {
				type: "string",
				value: "<end>",
				description: "Half day at the start, the end or both: start, end or both",
			},
			memo: { type: "string", value: "<text>", description: "Memo" },
			reference: { type: "string", value: "<text>", description: "Reference (default: type and dates)" },
		},
	},
	"vacations cancel": {
		summary: "Cancel a vacation request (an approved one goes back to the approver)",
		flags: {
			id: { type: "string", value: "<id>", required: true, description: 'Absence id, as "vacations list" prints it' },
			"dry-run": { type: "boolean", description: "Show the cancel button NetSuite offers and press nothing" },
		},
	},
	"timesheet list": {
		summary: "List the entries of one week of the timesheet",
		flags: {
			week: { type: "string", value: "<date>", description: "Monday of the week (default: current week)" },
		},
	},
	"timesheet fill": {
		summary: "Fill a week of the timesheet with one project",
		flags: {
			week: { type: "string", value: "<date>", description: "Monday of the week (default: current week)" },
			project: { type: "string", value: "<name>", required: true, description: "Project name" },
			task: { type: "string", value: "<name>", required: true, description: "Task name" },
			hours: { type: "string", value: "<hours>", required: true, description: "Hours per day, decimal or H:MM" },
			days: { type: "string", value: "<days>", description: "Days to fill (default: mon,tue,wed,thu,fri)" },
			activity: {
				type: "string",
				value: "<name>",
				description: "Activity label or id (default: Solution Delivery)",
			},
			memo: { type: "string", value: "<text>", description: "Memo (default: the task name)" },
			kind: { type: "string", value: "<kind>", description: "billable or non-billable (default: left to NetSuite)" },
			"dry-run": { type: "boolean", description: "Print the plan and write nothing" },
			force: { type: "boolean", description: "Write even when the week already has entries" },
		},
	},
	"timesheet add": {
		summary: "Add one row to the timesheet of a date",
		flags: {
			date: { type: "string", value: "<date>", required: true, description: "Day of the row, YYYY-MM-DD" },
			project: { type: "string", value: "<name>", required: true, description: "Project name" },
			task: { type: "string", value: "<name>", required: true, description: "Task name" },
			hours: { type: "string", value: "<hours>", required: true, description: "Hours, decimal or H:MM" },
			activity: {
				type: "string",
				value: "<name>",
				description: "Activity label or id (default: Solution Delivery)",
			},
			memo: { type: "string", value: "<text>", description: "Memo (default: the task name)" },
			kind: { type: "string", value: "<kind>", description: "billable or non-billable (default: left to NetSuite)" },
		},
	},
	"timesheet submit": {
		summary: "Submit one week of the timesheet for approval",
		flags: {
			week: { type: "string", value: "<date>", description: "Monday of the week (default: current week)" },
		},
	},
	"timesheet retract": {
		summary: "Retract one week of the timesheet so it can be filled again",
		flags: {
			week: { type: "string", value: "<date>", description: "Monday of the week (default: current week)" },
		},
	},
	"profile export": {
		summary: "Export the login browser profile, the cached session and the login cookies to an archive",
		argument: { name: "path", value: "<path>" },
		flags: {},
	},
	"profile import": {
		summary: "Import a browser profile archive exported by this CLI",
		argument: { name: "path", value: "<path>" },
		flags: {
			force: { type: "boolean", description: "Replace the browser profile already on this machine" },
		},
	},
};

const resourceSummaries = {
	projects: "Projects available for the timesheet",
	tasks: "Tasks available for the timesheet",
	vacations: "Absences and leave types",
	timesheet: "Timesheet entries",
	profile: "Login browser profile",
};

const CLEAR_ALONE_MESSAGE = '"--clear" cannot be combined with a command';

const flagLabel = (name, option) => `--${name}${option.type === "string" ? ` ${option.value}` : ""}`;

const sessionGlobals = (options) => ({
	cookieFile: options.cookieFile ?? null,
	json: options.json ?? false,
});

export const buildProgram = (dispatch) => {
	const program = new Command();
	program
		.hook("preSubcommand", () => {
			if (program.opts().clear === true) throw new UsageError(CLEAR_ALONE_MESSAGE);
		})
		.name("netsuite-cli")
		.description("NetSuite timesheet, project and vacation records of the signed-in employee")
		.enablePositionalOptions()
		.exitOverride()
		.configureOutput({
			outputError: (message, write) => write(message.replace(/^error: /, "netsuite-cli: ")),
		})
		.option("--cookie-file <path>", "Read the session cookie from a file, no browser")
		.option("--json", "Print the result as JSON")
		.option(
			"--clear",
			"Remove the browser profile, the cached session, the login cookies and the stored login page, then exit",
		)
		.addHelpText(
			"after",
			[
				"",
				"Usage: netsuite-cli <resource> <verb> [flags]",
				"       netsuite-cli login [url]",
				"       netsuite-cli --clear",
				"",
			].join("\n"),
		)
		.action((options) => {
			const [resource] = program.args;
			if (resource !== undefined) {
				const available = program.commands.map((entry) => entry.name()).join(", ");
				throw new UsageError(`unknown resource "${resource}"; available: ${available}`);
			}
			if (options.clear !== true) {
				throw new UsageError('missing the resource; run "netsuite-cli --help" for the command list');
			}
			const { removed, directory } = clearCache();
			const summary = removed
				? `Removed ${directory} and its contents (browser profile, cached session, login cookies and login page)`
				: `Nothing to remove in ${directory}`;
			const globals = sessionGlobals(options);
			emit(globals, { removed, directory }, () => summary);
			return 0;
		});

	program
		.command("login [url]")
		.description("Store the NetSuite sign-in page and sign in through the browser")
		.addHelpText(
			"after",
			'\nThe URL is required the first time and after "--clear"; later runs reuse the stored one.\n',
		)
		.action((url) => dispatch({ key: "login", flags: { url: url ?? null }, globals: sessionGlobals(program.opts()) }));

	const globalFlags = program.options.map((option) => option.long).filter((flag) => flag !== "--clear");

	for (const [key, command] of Object.entries(commands)) {
		const [resource, verb] = key.split(" ");
		const resourceCommand =
			program.commands.find((entry) => entry.name() === resource) ??
			program.command(resource).description(resourceSummaries[resource]);
		const leaf = resourceCommand.command(verb).description(command.summary);
		for (const [name, option] of Object.entries(command.flags)) {
			const label = flagLabel(name, option);
			if (option.required) leaf.requiredOption(label, option.description);
			else leaf.option(label, option.description, option.default);
		}
		const required = Object.entries(command.flags)
			.filter(([, option]) => option.required)
			.map(([name, option]) => flagLabel(name, option));
		if (required.length > 0) leaf.usage(`${required.join(" ")} [options]`);
		leaf.addOption(new Option("--clear").hideHelp());
		leaf.addHelpText("after", `\nGlobal flags go before the resource: ${globalFlags.join(", ")}.\n`);
		const run = (options, values) => {
			if (program.opts().clear === true || options.clear === true) {
				throw new UsageError(CLEAR_ALONE_MESSAGE);
			}
			return dispatch({ key, flags: { ...options, ...values }, globals: sessionGlobals(program.opts()) });
		};
		if (command.argument === undefined) {
			leaf.action((options) => run(options, {}));
		} else {
			leaf
				.argument(command.argument.value)
				.action((value, options) => run(options, { [command.argument.name]: value }));
		}
	}

	program.allowExcessArguments(true);

	return program;
};

const PROJECT_COLUMNS = [
	{ header: "Project", value: (project) => project.name },
	{ header: "Id", value: (project) => project.id },
];

const TASK_COLUMNS = [
	{ header: "Task", value: (task) => task.name },
	{ header: "Id", value: (task) => task.id },
];

const VACATION_COLUMNS = [
	{ header: "Type", value: (vacation) => vacation.typeLabel },
	{ header: "Start", value: (vacation) => vacation.startDate },
	{ header: "End", value: (vacation) => vacation.endDate },
	{ header: "Status", value: (vacation) => vacation.statusLabel },
	{ header: "Days", value: (vacation) => vacation.days },
	{ header: "Id", value: (vacation) => vacation.id },
];

const TIMESHEET_COLUMNS = [
	{ header: "Date", value: (entry) => entry.date },
	{ header: "Project", value: (entry) => entry.projectName },
	{ header: "Task", value: (entry) => entry.taskName },
	{ header: "Hours", value: (entry) => entry.hours },
	{ header: "Memo", value: (entry) => entry.memo },
];

const emit = (globals, value, render) => process.stdout.write(`${globals.json ? formatJson(value) : render(value)}\n`);

const write = (globals, rows, columns) => emit(globals, rows, (rows) => formatTable(rows, columns));

const weekLine = ({ totalMinutes, weekStart }) => `${formatHours(totalMinutes)} in the week of ${weekStart}`;

const writeWeek = (globals, week, columns) =>
	emit(
		globals,
		week,
		(week) => `${formatTable(week.entries, columns)}\n${weekLine(week)}${week.submitted ? ", submitted" : ""}`,
	);

const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const NO_HALF_DAYS = { halfStart: false, halfEnd: false };

const HALF_DAYS = new Map([
	["start", { halfStart: true, halfEnd: false }],
	["end", { halfStart: false, halfEnd: true }],
	["both", { halfStart: true, halfEnd: true }],
]);

export const halfDaysOf = (value) => {
	if (value === undefined) return NO_HALF_DAYS;
	const halfDays = HALF_DAYS.get(value.trim().toLowerCase());
	if (!halfDays) throw new UsageError(`--half takes start, end or both, not "${value}"`);
	return halfDays;
};

export const weekDaysOf = (weekStart, value) => {
	const names = (value ?? "mon,tue,wed,thu,fri").split(",").map((name) => name.trim().toLowerCase());
	const indexes = names.map((name) => {
		const index = DAY_NAMES.indexOf(name.slice(0, 3));
		if (index === -1) throw new UsageError(`--days takes day names such as mon,tue, not "${name}"`);
		return index;
	});
	return weekDates(weekStart).filter((_, index) => indexes.includes(index));
};

const isoDate = (flagName, value) => {
	if (value === undefined || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
	throw new UsageError(`--${flagName} takes a date as YYYY-MM-DD, not "${value}"`);
};

const BILLABLE_BY_KIND = { billable: true, "non-billable": false };

export const billableOf = (kind) => {
	if (kind === undefined || Object.hasOwn(BILLABLE_BY_KIND, kind)) return BILLABLE_BY_KIND[kind];
	throw new UsageError(`--kind takes billable or non-billable, not "${kind}"`);
};

const isoYear = (value) => {
	if (value === undefined || /^\d{4}$/.test(value)) return value;
	throw new UsageError(`--year takes a year as YYYY, not "${value}"`);
};

const BALANCE_FIGURES = ["contractual", "carriedForward", "entitlement", "booked", "pending", "remaining"];
const BALANCE_NOTES = { booked: "approved annual leave", pending: "awaiting approval" };

const itemOf = (key) => {
	const words = key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
	return `${words[0].toUpperCase()}${words.slice(1)}`;
};

export const balanceLines = (balance) => [
	...BALANCE_FIGURES.map((key) => ({ item: itemOf(key), days: balance[key], note: BALANCE_NOTES[key] })),
	...balance.unrecorded.map((absence) => ({
		item: "Not counted",
		days: absence.days,
		note: `${absence.startDate} → ${absence.endDate} has no recorded hours (id ${absence.id})`,
	})),
	...balance.adjustments.map((adjustment) => ({
		item: adjustment.type,
		days: adjustment.days,
		note: `separate balance ${adjustment.effectiveFrom} → ${adjustment.effectiveUntil ?? "open"}`,
	})),
];

const BALANCE_COLUMNS = [
	{ header: "Item", value: (line) => line.item },
	{ header: "Days", value: (line) => line.days },
	{ header: "Note", value: (line) => line.note },
];

const POT_COLUMNS = [
	{ header: "Pot", value: (pot) => pot.name },
	{ header: "Period", value: (pot) => `${pot.periodStart ?? "open"} → ${pot.periodEnd ?? "open"}` },
	{ header: "Unit", value: (pot) => pot.unit },
	{ header: "Entitlement", value: (pot) => pot.entitlement },
	{ header: "Brought fwd", value: (pot) => pot.broughtForward },
	{ header: "Taken", value: (pot) => pot.taken },
	{ header: "Booked", value: (pot) => pot.booked },
	{ header: "Available", value: (pot) => pot.available },
	{ header: "To date", value: (pot) => pot.availableToDate },
];

export const potColumns = (pots) =>
	POT_COLUMNS.filter(({ header }) => header !== "Unit" || pots.some((pot) => pot.unit === "hours"));

export const absenceRangeOf = ({ from, to }, today = format(new Date(), "yyyy-MM-dd")) => {
	const range = { from: isoDate("from", from) ?? today, to: isoDate("to", to) ?? null };
	if (range.to !== null && range.to < range.from) {
		throw new UsageError(
			from === undefined
				? `--to ${range.to} is before today, where the range starts by default; add --from to look back`
				: `--to ${range.to} is before --from ${range.from}`,
		);
	}
	return range;
};

const resolveProjectAndTask = async (client, weekStart, flags) => {
	const { project, tasks } = await resolveProjectTasks(client, weekStart, flags.project);
	return { project, task: resolveChoice(tasks, flags.task, "task") };
};

const billableLine = ({ billable }) => (billable === undefined ? "" : `, ${billable ? "billable" : "non-billable"}`);

const writeReport = (globals, report, { dryRun = false } = {}) =>
	emit(globals, report, (report) => {
		const counts = `${report.create} created, ${report.replace} replaced, ${report.remove} removed`;
		return `${dryRun ? "Plan:" : "Wrote"} ${counts}, ${weekLine(report)}${billableLine(report)}`;
	});

export const cancelLine = ({ id, reference, statusId, statusLabel, changed, dryRun, button }) => {
	const subject = `${reference} (id ${id})`;
	if (dryRun) return `Would press "${button}" on ${subject}, now ${statusLabel}`;
	const cancelled = statusId === CANCELLED;
	if (!changed)
		return cancelled ? `Already cancelled: ${subject}` : `Already asked to cancel: ${subject}, ${statusLabel}`;
	return cancelled ? `Cancelled ${subject}` : `Asked to cancel ${subject}: ${statusLabel}, the approver must confirm`;
};

export const handlers = {
	login: async ({ globals, flags, signIn = loginThroughBrowser }) => {
		if (globals.cookieFile !== null) {
			throw new UsageError('"login" signs in through the browser, so it cannot be combined with "--cookie-file"');
		}
		const loginUrl = flags.url === null ? storedLoginUrl() : flags.url;
		if (loginUrl === null) {
			throw new UsageError('login has no stored sign-in page yet; pass it: "netsuite-cli login <url>"');
		}
		if (!isNetsuiteLoginUrl(loginUrl)) {
			throw new UsageError(`login takes the NetSuite sign-in page as an https URL, not "${loginUrl}"`);
		}
		const { account } = await signIn({ loginUrl, headless: false });
		emit(globals, { account }, () => `Signed in to ${account} (session cached in ${SESSION_CACHE_PATH})`);
	},
	"projects list": async ({ client, globals }) => {
		const { projects } = await fetchProjectChoices(client, weekStartOf());
		write(globals, projects, PROJECT_COLUMNS);
	},
	"tasks list": async ({ client, globals, flags }) => {
		const { tasks } = await resolveProjectTasks(client, weekStartOf(), flags.project);
		write(globals, tasks, TASK_COLUMNS);
	},
	"vacations list": async ({ client, globals, flags }) => {
		write(globals, await listAbsences(client, absenceRangeOf(flags)), VACATION_COLUMNS);
	},
	"vacations balance": async ({ client, globals, flags }) => {
		const year = isoYear(flags.year) ?? String(new Date().getFullYear());
		const balance = await fetchLeaveBalance(client, { year });
		emit(
			globals,
			balance,
			(balance) =>
				`Annual leave ${balance.periodStart} → ${balance.periodEnd}\n${formatTable(balanceLines(balance), BALANCE_COLUMNS)}`,
		);
	},
	"vacations report": async ({ client, globals, flags }) => {
		const date = isoDate("date", flags.date) ?? format(new Date(), "yyyy-MM-dd");
		const report = await fetchLeaveReport(client, { date });
		emit(globals, report, (report) =>
			report.pots.length === 0
				? `The Leave Report holds no leave pot on ${report.date}`
				: `Leave report as of ${report.date}\n${formatTable(report.pots, potColumns(report.pots))}`,
		);
	},
	"timesheet list": async ({ client, globals, flags }) => {
		const weekStart = isoDate("week", flags.week) ?? weekStartOf();
		writeWeek(globals, await listTimesheet(client, weekStart), TIMESHEET_COLUMNS);
	},
	"timesheet fill": async ({ client, globals, flags }) => {
		const billable = billableOf(flags.kind);
		const weekStart = isoDate("week", flags.week) ?? weekStartOf();
		const { project, task } = await resolveProjectAndTask(client, weekStart, flags);
		const report = await fillTimesheet(client, {
			weekStart,
			project,
			task,
			hours: flags.hours,
			days: weekDaysOf(weekStart, flags.days),
			activityId: resolveActivity(flags.activity ?? "71").id,
			memo: flags.memo ?? task.name,
			billable,
			dryRun: flags.dryRun,
			force: flags.force,
		});
		writeReport(globals, report, { dryRun: flags.dryRun });
	},
	"timesheet add": async ({ client, globals, flags }) => {
		const billable = billableOf(flags.kind);
		const date = isoDate("date", flags.date);
		const weekStart = weekStartOf(parseISO(date));
		const { project, task } = await resolveProjectAndTask(client, weekStart, flags);
		const report = await addTimeEntry(client, {
			date,
			project,
			task,
			hours: flags.hours,
			activityId: resolveActivity(flags.activity ?? "71").id,
			memo: flags.memo ?? task.name,
			billable,
		});
		writeReport(globals, report);
	},
	"timesheet submit": async ({ client, globals, flags }) => {
		const weekStart = isoDate("week", flags.week) ?? weekStartOf();
		const report = await submitTimesheet(client, weekStart);
		const line = weekLine(report);
		emit(globals, report, () => (report.alreadySubmitted ? `Already submitted: ${line}` : `Submitted ${line}`));
	},
	"timesheet retract": async ({ client, globals, flags }) => {
		const weekStart = isoDate("week", flags.week) ?? weekStartOf();
		const report = await retractTimesheet(client, weekStart);
		const line = weekLine(report);
		emit(globals, report, () => (report.alreadyOpen ? `Already open: ${line}` : `Retracted ${line}`));
	},
	"vacations create": async ({ client, globals, flags }) => {
		const type = resolveLeaveType(flags.type);
		const created = await createAbsence(client, {
			typeId: type.id,
			typeLabel: type.name,
			startDate: isoDate("start", flags.start),
			endDate: isoDate("end", flags.end),
			memo: flags.memo ?? "",
			reference: flags.reference,
			...halfDaysOf(flags.half),
		});
		const counted = typeof created.days === "number" ? `, ${created.days} ${created.days === 1 ? "day" : "days"}` : "";
		emit(globals, created, () => `Created ${created.reference} (id ${created.id})${counted}`);
	},
	"vacations cancel": async ({ client, globals, flags }) => {
		const outcome = await cancelAbsence(client, { id: flags.id, dryRun: flags.dryRun === true });
		emit(globals, outcome, () => cancelLine(outcome));
	},
	"profile export": async ({ globals, flags }) => {
		const { archive, bytes } = await exportProfile({ archivePath: flags.path });
		emit(globals, { archive, bytes }, () => `Exported the browser profile to ${archive} (${bytes} bytes)`);
	},
	"profile import": async ({ globals, flags }) => {
		const { archive, profile, session, loginCookies } = await importProfile({
			archivePath: flags.path,
			force: flags.force,
		});
		const restored = [session === true && "the cached session", loginCookies === true && "the login cookies"].filter(
			Boolean,
		);
		const restoredNote = restored.length === 0 ? "" : ` and ${restored.join(" and ")}`;
		emit(
			globals,
			{ archive, profile, session, loginCookies },
			() => `Imported the browser profile into ${profile}${restoredNote}`,
		);
	},
};

const SESSION_FREE_COMMANDS = new Set(["login", "profile export", "profile import"]);

export const USAGE_VALIDATORS = {
	"vacations create": (flags) => {
		isoDate("start", flags.start);
		isoDate("end", flags.end);
		halfDaysOf(flags.half);
	},
	"vacations cancel": (flags) => absenceIdOf(flags.id),
};

const runCommand = async ({ key, flags, globals }) => {
	const handler = handlers[key];
	if (handler === undefined) {
		throw new UsageError(`"${key}" is not implemented yet`);
	}
	USAGE_VALIDATORS[key]?.(flags);
	if (SESSION_FREE_COMMANDS.has(key)) return (await handler({ globals, flags })) ?? 0;
	const { createClient } = await import("../src/client.mjs");
	const client = await createClient(globals);
	return (await handler({ client, globals, flags })) ?? 0;
};

export const errorReport = (error) => {
	if (error instanceof UsageError) return { exitCode: 1, message: error.message };
	const message =
		error instanceof NetsuiteError && error.detail
			? `${error.message}: ${error.detail}`
			: error instanceof Error
				? error.message
				: String(error);
	return { exitCode: 2, message };
};

export const main = async (argv) => {
	try {
		const program = buildProgram(runCommand);
		await program.parseAsync(argv, { from: "user" });
		return 0;
	} catch (error) {
		if (error instanceof CommanderError) return error.exitCode;
		const { exitCode, message } = errorReport(error);
		process.stderr.write(`netsuite-cli: ${message}\n`);
		return exitCode;
	}
};

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2));
}
