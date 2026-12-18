import { NetsuiteError, UsageError } from "./errors.mjs";
import {
	APPROVAL_REQUESTED,
	APPROVAL_STATUSES,
	APPROVED,
	BANK_HOLIDAY_TYPE,
	CANCEL_REQUESTED,
	CANCELLED,
	LEAVE_TYPES,
	labelOf,
} from "./labels.mjs";
import { weekStartOf } from "./schedule.mjs";

const ABSENCE_RECORD = "customrecord_ct_hr_extendedtimeentry";

export const RESOLVE_PATH = "/app/common/scripting/nlapijsonhandler.nl";

const ABSENCE_COLUMNS =
	"id, custrecord_ct_hr_ext_leaveabsencetype, TO_CHAR(custrecord_ct_hr_absencestartdate2, 'YYYY-MM-DD') AS startdate, TO_CHAR(custrecord_ct_hr_absenceenddate2, 'YYYY-MM-DD') AS enddate, custrecord_ct_hr_approvalstatus, custrecord_ct_hr_ext_days_dur, custrecord_ct_hr_ext_hours_dur";

export const ABSENCE_QUERY = `SELECT ${ABSENCE_COLUMNS} FROM ${ABSENCE_RECORD}`;

export const EMPLOYEE_ID_QUERY = (weekStart) =>
	`SELECT employee FROM timesheet WHERE startdate = TO_DATE('${weekStart}', 'YYYY-MM-DD')`;

export const EMPLOYEE_ABSENCES_QUERY = (employeeId) =>
	`SELECT ${ABSENCE_COLUMNS} FROM ${ABSENCE_RECORD} WHERE custrecord_ct_hr_lap_employeeid = '${employeeId}'`;

const toAbsence = (row) => {
	const typeId = String(row.custrecord_ct_hr_ext_leaveabsencetype);
	const statusId = String(row.custrecord_ct_hr_approvalstatus);
	return {
		id: String(row.id),
		typeId,
		typeLabel: labelOf(LEAVE_TYPES, typeId),
		startDate: row.startdate,
		endDate: row.enddate,
		statusId,
		statusLabel: labelOf(APPROVAL_STATUSES, statusId),
		days: row.custrecord_ct_hr_ext_days_dur,
		hours: row.custrecord_ct_hr_ext_hours_dur,
	};
};

export const EMPLOYEE_ABSENCE_QUERY = (employeeId, id) => `${EMPLOYEE_ABSENCES_QUERY(employeeId)} AND id = ${id}`;

export const employeeAbsences = async (client, employeeId) =>
	(await client.suiteql(EMPLOYEE_ABSENCES_QUERY(employeeId))).map(toAbsence);

export const listAbsences = async (client, { from, to }) => {
	const rows = await client.suiteql(ABSENCE_QUERY);
	return rows
		.map(toAbsence)
		.filter((row) => row.endDate >= from && (to === null || row.startDate <= to) && row.statusId !== CANCELLED)
		.sort((left, right) => left.startDate.localeCompare(right.startDate));
};

export const currentEmployeeId = async (client) => {
	const weekStart = weekStartOf();
	const ids = [...new Set((await client.suiteql(EMPLOYEE_ID_QUERY(weekStart))).map((row) => String(row.employee)))];
	if (ids.length === 1) return ids[0];
	throw new UsageError(
		ids.length === 0
			? `No timesheet exists for the week starting ${weekStart}, so the CLI cannot tell which employee is signed in.`
			: `The timesheets of the week starting ${weekStart} name several employees (${ids.join(", ")}).`,
	);
};

export const createAbsence = async (
	client,
	{ typeId, typeLabel, startDate, endDate = startDate, memo = "", reference },
) => {
	if (endDate < startDate) {
		throw new UsageError(`The end date ${endDate} is before the start date ${startDate}.`);
	}
	const employeeId = await currentEmployeeId(client);
	const existing = (await employeeAbsences(client, employeeId)).filter((row) => row.statusId !== CANCELLED);
	const clash = existing.find((row) => row.startDate <= endDate && startDate <= row.endDate);
	if (clash) {
		throw new UsageError(
			`${startDate} → ${endDate} overlaps ${clash.typeLabel} ${clash.startDate} → ${clash.endDate} (id ${clash.id}).`,
		);
	}

	const name = reference ?? `${typeLabel ?? labelOf(LEAVE_TYPES, typeId)} ${startDate} → ${endDate}`;
	const { headers } = await client.requestRaw(`/services/rest/record/v1/${ABSENCE_RECORD}`, {
		method: "POST",
		body: {
			name,
			custrecord_ct_hr_lap_employeeid: { id: employeeId },
			custrecord_ct_hr_ext_leaveabsencetype: { id: typeId },
			custrecord_ct_hr_absencestartdate2: startDate,
			custrecord_ct_hr_absenceenddate2: endDate,
			custrecord_ct_hr_memo2: memo,
			custrecord_ct_hr_approvalstatus: { id: APPROVAL_REQUESTED },
			custrecord_ct_hr_islapsubmitted: true,
		},
	});
	const id = headers.get("location")?.split("/").filter(Boolean).pop();
	if (!id)
		throw new NetsuiteError("NetSuite accepted the absence but returned no Location header, so its id is unknown.");
	return { id, reference: name };
};

const absenceOf = async (client, employeeId, id) =>
	(await client.suiteql(EMPLOYEE_ABSENCE_QUERY(employeeId, id))).map(toAbsence)[0];

const ENTITIES = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

const decodeHtml = (text) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
		if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? entity;
		const point = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
		return String.fromCodePoint(point);
	});

// The record page lists its workflow buttons in a hidden field, four values per button separated by
// U+0005: field name, label, workflow action id and workflow instance id. NetSuite's own
// NS.Workflow.getButtons reads the same field.
export const workflowButtonsOf = (page) => {
	const input = /<input\b[^>]*\bname=["']workflowbuttons["'][^>]*>/i.exec(page)?.[0];
	const value = input === undefined ? "" : (/\bvalue=(["'])(.*?)\1/s.exec(input)?.[2] ?? "");
	const tokens = decodeHtml(value).split("\u0005");
	const buttons = [];
	for (let index = 0; index + 3 < tokens.length; index += 4) {
		const [name, label, actionId, instanceId] = tokens.slice(index, index + 4);
		buttons.push({ name, label: label.trim(), actionId, instanceId });
	}
	return buttons;
};

const RECORD_PAGE_PATH = "/app/common/custom/custrecordentry.nl?";

// The page address carries the account's internal id of the record type, so it is resolved rather
// than built.
const recordPageOf = async (client, id) => {
	const text = await client.form(RESOLVE_PATH, {
		jrid: "1",
		jrmethod: "remoteObject.resolveURL",
		jrparams: JSON.stringify(["RECORD", ABSENCE_RECORD, id, null]),
	});
	let path;
	try {
		path = JSON.parse(text)?.result;
	} catch {
		path = undefined;
	}
	if (typeof path === "string" && path.startsWith(RECORD_PAGE_PATH)) return path;
	throw new NetsuiteError(`NetSuite did not give the address of the page of absence ${id}.`, {
		detail: String(text).trim().split("\n")[0].slice(0, 200) || null,
	});
};

// What NS.Workflow.buttonClick does in the browser: open the record page again with the action and
// the instance of the clicked button.
const buttonClickPath = (page, button) => {
	const url = new URL(page, "https://netsuite.invalid");
	url.searchParams.set("workflowbutton", button.actionId);
	url.searchParams.set("workflowbuttoninstanceid", button.instanceId);
	return `${url.pathname}${url.search}`;
};

const CANCEL_LABEL = /^cancel\b/i;
const CANCEL_STATUSES = [CANCELLED, CANCEL_REQUESTED];

const outcomeOf = (absence, fields) => ({
	id: absence.id,
	reference: `${absence.typeLabel} ${absence.startDate} → ${absence.endDate}`,
	statusId: absence.statusId,
	statusLabel: absence.statusLabel,
	...fields,
});

export const cancelAbsence = async (client, { id, dryRun = false }) => {
	const absenceId = String(id ?? "").trim();
	if (!/^\d+$/.test(absenceId)) {
		throw new UsageError(`--id takes the numeric id that "vacations list" prints, not "${id}"`);
	}
	const employeeId = await currentEmployeeId(client);
	const absence = await absenceOf(client, employeeId, absenceId);
	if (absence === undefined) {
		throw new UsageError(
			`The signed-in employee has no absence with id ${absenceId}; "vacations list" prints the ids.`,
		);
	}
	if (CANCEL_STATUSES.includes(absence.statusId)) return outcomeOf(absence, { changed: false });
	if (absence.typeId === BANK_HOLIDAY_TYPE) {
		throw new UsageError(`Absence ${absenceId} is a company Bank Holiday, not a leave request.`);
	}
	if (absence.statusId !== APPROVED && absence.statusId !== APPROVAL_REQUESTED) {
		throw new UsageError(`Absence ${absenceId} is ${absence.statusLabel}, so there is nothing to cancel.`);
	}

	const page = await recordPageOf(client, absenceId);
	const buttons = workflowButtonsOf(await client.text(page));
	const cancels = buttons.filter((button) => CANCEL_LABEL.test(button.label));
	if (cancels.length !== 1) {
		const offered = buttons.map((button) => `"${button.label}"`).join(", ") || "none";
		throw new NetsuiteError(
			`NetSuite offers ${cancels.length === 0 ? "no" : "more than one"} cancel button on absence ${absenceId} (${absence.statusLabel}); its buttons: ${offered}. Cancel it in the NetSuite web UI.`,
		);
	}
	const [button] = cancels;
	if (dryRun) return outcomeOf(absence, { changed: false, dryRun: true, button: button.label });

	try {
		await client.text(buttonClickPath(page, button));
	} catch (error) {
		throw new NetsuiteError(
			`NetSuite failed to run "${button.label}" on absence ${absenceId}. Check its status with "vacations list" before trying again.`,
			{ status: error.status ?? null, detail: error.detail ?? error.message },
		);
	}
	const after = await absenceOf(client, employeeId, absenceId);
	if (after === undefined || !CANCEL_STATUSES.includes(after.statusId)) {
		throw new NetsuiteError(
			`NetSuite ran "${button.label}" on absence ${absenceId}, but it is still ${after?.statusLabel ?? "unreadable"}. Check it in the NetSuite web UI.`,
		);
	}
	return outcomeOf(after, { changed: true, button: button.label });
};
