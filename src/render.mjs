import { format } from "date-fns/format";
import { CANCELLED } from "./absence-labels.mjs";
import { UsageError } from "./errors.mjs";
import { formatJson, formatTable } from "./output.mjs";
import { formatHours, weekDates } from "./schedule.mjs";

export const PROJECT_COLUMNS = [
	{ header: "Project", value: (project) => project.name },
	{ header: "Id", value: (project) => project.id },
];

export const TASK_COLUMNS = [
	{ header: "Task", value: (task) => task.name },
	{ header: "Id", value: (task) => task.id },
];

export const VACATION_COLUMNS = [
	{ header: "Type", value: (vacation) => vacation.typeLabel },
	{ header: "Start", value: (vacation) => vacation.startDate },
	{ header: "End", value: (vacation) => vacation.endDate },
	{ header: "Status", value: (vacation) => vacation.statusLabel },
	{ header: "Days", value: (vacation) => vacation.days },
	{ header: "Id", value: (vacation) => vacation.id },
];

export const TEAM_VACATION_COLUMNS = [
	{ header: "Employee", value: (vacation) => vacation.employee },
	...VACATION_COLUMNS.filter(({ header }) => header !== "Id"),
];

export const TIMESHEET_COLUMNS = [
	{ header: "Date", value: (entry) => entry.date },
	{ header: "Project", value: (entry) => entry.projectName },
	{ header: "Task", value: (entry) => entry.taskName },
	{ header: "Hours", value: (entry) => entry.hours },
	{ header: "Billable", value: (entry) => (entry.billable ? "yes" : "no") },
	{ header: "Memo", value: (entry) => entry.memo },
];

export const BALANCE_COLUMNS = [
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

const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const weekDaysOf = (weekStart, value) => {
	const names = (value ?? "mon,tue,wed,thu,fri").split(",").map((name) => name.trim().toLowerCase());
	const indexes = names.map((name) => {
		const index = DAY_NAMES.indexOf(name.slice(0, 3));
		if (index === -1) throw new UsageError(`--days takes day names such as mon,tue, not "${name}"`);
		return index;
	});
	return weekDates(weekStart).filter((_, index) => indexes.includes(index));
};

export const isoDate = (flagName, value) => {
	if (value === undefined || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
	throw new UsageError(`--${flagName} takes a date as YYYY-MM-DD, not "${value}"`);
};

export const isoYear = (value) => {
	if (value === undefined || /^\d{4}$/.test(value)) return value;
	throw new UsageError(`--year takes a year as YYYY, not "${value}"`);
};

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

export const weekLine = ({ totalMinutes, weekStart }) => `${formatHours(totalMinutes)} in the week of ${weekStart}`;

export const cancelLine = ({ id, reference, statusId, statusLabel, changed, dryRun, button }) => {
	const subject = `${reference} (id ${id})`;
	if (dryRun) return `Would press "${button}" on ${subject}, now ${statusLabel}`;
	const cancelled = statusId === CANCELLED;
	if (!changed)
		return cancelled ? `Already cancelled: ${subject}` : `Already asked to cancel: ${subject}, ${statusLabel}`;
	return cancelled ? `Cancelled ${subject}` : `Asked to cancel ${subject}: ${statusLabel}, the approver must confirm`;
};

export const writeReport = (globals, report, { dryRun = false } = {}) =>
	emit(globals, report, (report) => {
		const counts = `${report.create} created, ${report.replace} replaced, ${report.remove} removed`;
		return `${dryRun ? "Plan:" : "Wrote"} ${counts}, ${weekLine(report)}`;
	});

export const emit = (globals, value, render) =>
	process.stdout.write(`${globals.json ? formatJson(value) : render(value)}\n`);

export const write = (globals, rows, columns) => emit(globals, rows, (rows) => formatTable(rows, columns));

export const writeWeek = (globals, week, columns) =>
	emit(
		globals,
		week,
		(week) => `${formatTable(week.entries, columns)}\n${weekLine(week)}${week.submitted ? ", submitted" : ""}`,
	);
