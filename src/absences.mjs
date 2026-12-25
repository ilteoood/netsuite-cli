import { decodeHTMLAttribute } from "entities";
import { SIGNED_IN_EMPLOYEE } from "./employee.mjs";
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

export const ABSENCE_QUERY = `SELECT ${ABSENCE_COLUMNS} FROM ${ABSENCE_RECORD} WHERE custrecord_ct_hr_lap_employeeid IN (${SIGNED_IN_EMPLOYEE})`;

const endsBeforeTheRange = (to) =>
	to === null ? "" : ` AND custrecord_ct_hr_absencestartdate2 <= TO_DATE('${to}', 'YYYY-MM-DD')`;

export const TEAM_ABSENCE_QUERY = ({ from, to }) =>
	`SELECT ${ABSENCE_COLUMNS}, BUILTIN.DF(custrecord_ct_hr_lap_employeeid) AS employee FROM ${ABSENCE_RECORD} WHERE custrecord_ct_hr_lap_employeeid NOT IN (${SIGNED_IN_EMPLOYEE}) AND custrecord_ct_hr_approvalstatus != '${CANCELLED}' AND custrecord_ct_hr_absenceenddate2 >= TO_DATE('${from}', 'YYYY-MM-DD')${endsBeforeTheRange(to)}`;

export const EMPLOYEE_ID_QUERY = (weekStart) =>
	`SELECT employee FROM timesheet WHERE startdate = TO_DATE('${weekStart}', 'YYYY-MM-DD') AND employee IN (${SIGNED_IN_EMPLOYEE})`;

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

export const absenceIdOf = (id) => {
	const absenceId = String(id ?? "").trim();
	if (!/^\d+$/.test(absenceId)) {
		throw new UsageError(`--id takes the numeric id that "vacations list" prints, not "${id}"`);
	}
	return absenceId;
};

export const EMPLOYEE_ABSENCE_QUERY = (employeeId, id) =>
	`${EMPLOYEE_ABSENCES_QUERY(employeeId)} AND id = ${absenceIdOf(id)}`;

export const employeeAbsences = async (client, employeeId) =>
	(await client.suiteql(EMPLOYEE_ABSENCES_QUERY(employeeId))).map(toAbsence);

const toTeamAbsence = (row) => ({ employee: String(row.employee ?? ""), ...toAbsence(row) });

const overlapping =
	({ from, to }) =>
	(row) =>
		row.endDate >= from && (to === null || row.startDate <= to) && row.statusId !== CANCELLED;

export const listAbsences = async (client, { from, to }) => {
	const rows = await client.suiteql(ABSENCE_QUERY);
	return rows
		.map(toAbsence)
		.filter(overlapping({ from, to }))
		.sort((left, right) => left.startDate.localeCompare(right.startDate));
};

export const listTeamAbsences = async (client, range) => {
	const rows = await client.suiteql(TEAM_ABSENCE_QUERY(range));
	return rows
		.map(toTeamAbsence)
		.sort(
			(left, right) => left.startDate.localeCompare(right.startDate) || left.employee.localeCompare(right.employee),
		);
};

export const currentEmployeeId = async (client) => {
	const weekStart = weekStartOf();
	const [row] = await client.suiteql(EMPLOYEE_ID_QUERY(weekStart));
	if (row === undefined) {
		throw new UsageError(
			`No timesheet exists for the week starting ${weekStart}, so the CLI cannot tell which employee is signed in.`,
		);
	}
	return String(row.employee);
};

const START_FULL = "custrecord_ct_hr_extstartdatefulldayabs";
const START_HALF = "custrecord_ct_hr_extstartdatehalfdayabs";
const END_FULL = "custrecord_ct_hr_extenddatefulldayabs";
const END_HALF = "custrecord_ct_hr_extenddatehalfdayabs";
const SINGLE_HALF_DAY_BOXES = {
	[START_FULL]: false,
	[START_HALF]: true,
	[END_FULL]: false,
	[END_HALF]: false,
};

const dayBoxes = ({ singleDay, halfStart, halfEnd }) =>
	singleDay
		? SINGLE_HALF_DAY_BOXES
		: { [START_FULL]: !halfStart, [START_HALF]: halfStart, [END_FULL]: !halfEnd, [END_HALF]: halfEnd };

const referenceOf = ({ label, startDate, endDate, singleDay, halfStart, halfEnd }) => {
	if (singleDay && (halfStart || halfEnd)) return `${label} ${startDate} (half day)`;
	const half = (isHalf) => (isHalf ? " (half day)" : "");
	return `${label} ${startDate}${half(halfStart)} → ${endDate}${half(halfEnd)}`;
};

const readBack = async (client, id, sent) => {
	let stored;
	try {
		stored = await client.request(`/services/rest/record/v1/${ABSENCE_RECORD}/${id}`);
	} catch (error) {
		throw new NetsuiteError(
			`NetSuite filed absence ${id} and notified the approver, but the CLI could not read it back to check its half days. Check it in NetSuite.`,
			{ status: error.status ?? null, detail: error.detail ?? error.message },
		);
	}
	const differing = Object.keys(sent).filter((field) => (stored?.[field] === true) !== sent[field]);
	if (differing.length > 0) {
		throw new NetsuiteError(
			`NetSuite filed absence ${id} and notified the approver, but not as asked (${differing.join(", ")} differ). Fix it in NetSuite.`,
		);
	}
	const raw = stored.custrecord_ct_hr_ext_days_dur;
	if (raw == null || raw === "") return null;
	const days = Number(raw);
	return Number.isFinite(days) ? days : null;
};

export const createAbsence = async (
	client,
	{ typeId, typeLabel, startDate, endDate = startDate, memo = "", reference, halfStart = false, halfEnd = false },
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

	const singleDay = startDate === endDate;
	const half = halfStart || halfEnd;
	const boxes = half ? dayBoxes({ singleDay, halfStart, halfEnd }) : {};
	const label = typeLabel ?? labelOf(LEAVE_TYPES, typeId);
	const name = reference ?? referenceOf({ label, startDate, endDate, singleDay, halfStart, halfEnd });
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
			...boxes,
		},
	});
	const id = headers.get("location")?.split("/").filter(Boolean).pop();
	if (!id)
		throw new NetsuiteError("NetSuite accepted the absence but returned no Location header, so its id is unknown.");
	if (!half) return { id, reference: name };
	return { id, reference: name, days: await readBack(client, id, boxes) };
};

const absenceOf = async (client, employeeId, id) =>
	(await client.suiteql(EMPLOYEE_ABSENCE_QUERY(employeeId, id))).map(toAbsence)[0];

const WORKFLOW_BUTTONS_FIELD = /<input\b[^>]*\bname=["']workflowbuttons["'][^>]*>/i;
const VALUE_ATTRIBUTE = /\bvalue=(["'])(.*?)\1/s;
const WORKFLOW_BUTTON_SEPARATOR = "\u0005";
const VALUES_PER_WORKFLOW_BUTTON = 4;

export const workflowButtonsOf = (page) => {
	const input = WORKFLOW_BUTTONS_FIELD.exec(page)?.[0];
	const value = input === undefined ? "" : (VALUE_ATTRIBUTE.exec(input)?.[2] ?? "");
	const tokens = decodeHTMLAttribute(value).split(WORKFLOW_BUTTON_SEPARATOR);
	const buttons = [];
	for (let index = 0; index + VALUES_PER_WORKFLOW_BUTTON <= tokens.length; index += VALUES_PER_WORKFLOW_BUTTON) {
		const [name, label, actionId, instanceId] = tokens.slice(index, index + VALUES_PER_WORKFLOW_BUTTON);
		buttons.push({ name, label: label.trim(), actionId, instanceId });
	}
	return buttons;
};

const RECORD_PAGE_PATH = "/app/common/custom/custrecordentry.nl?";

const resolveRecordPage = async (client, id) => {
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

const workflowButtonPressPath = (page, button) => {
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
	const absenceId = absenceIdOf(id);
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

	const page = await resolveRecordPage(client, absenceId);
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
		await client.text(workflowButtonPressPath(page, button));
	} catch (error) {
		throw new NetsuiteError(
			`NetSuite failed to run "${button.label}" on absence ${absenceId}. Check its status with "vacations list" before trying again.`,
			{ status: error.status ?? null, detail: error.detail ?? error.message },
		);
	}
	let after;
	try {
		after = await absenceOf(client, employeeId, absenceId);
	} catch (error) {
		throw new NetsuiteError(
			`NetSuite ran "${button.label}" on absence ${absenceId}, but the CLI could not read the status back. Check it with "vacations list" or in the NetSuite web UI before trying again.`,
			{ status: error.status ?? null, detail: error.detail ?? error.message },
		);
	}
	if (after === undefined || !CANCEL_STATUSES.includes(after.statusId)) {
		throw new NetsuiteError(
			`NetSuite ran "${button.label}" on absence ${absenceId}, but it is still ${after?.statusLabel ?? "unreadable"}. Check it in the NetSuite web UI.`,
		);
	}
	return outcomeOf(after, { changed: true, button: button.label });
};
