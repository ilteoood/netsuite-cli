import { NetsuiteError, UsageError } from "./errors.mjs";
import { APPROVAL_REQUESTED, APPROVAL_STATUSES, CANCELLED, LEAVE_TYPES, labelOf } from "./labels.mjs";
import { weekStartOf } from "./schedule.mjs";

const ABSENCE_RECORD = "customrecord_ct_hr_extendedtimeentry";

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

const START_FULL = "custrecord_ct_hr_extstartdatefulldayabs";
const START_HALF = "custrecord_ct_hr_extstartdatehalfdayabs";
const END_FULL = "custrecord_ct_hr_extenddatefulldayabs";
const END_HALF = "custrecord_ct_hr_extenddatehalfdayabs";
const DAY_BOXES = {
	[START_FULL]: "start full",
	[START_HALF]: "start half",
	[END_FULL]: "end full",
	[END_HALF]: "end half",
};

// The four boxes of the absence form. NetSuite keeps a single half day on the start date only, with
// both boxes of the end date clear.
const dayBoxes = ({ singleDay, halfStart, halfEnd }) =>
	singleDay
		? { [START_FULL]: false, [START_HALF]: true, [END_FULL]: false, [END_HALF]: false }
		: { [START_FULL]: !halfStart, [START_HALF]: halfStart, [END_FULL]: !halfEnd, [END_HALF]: halfEnd };

const describeBoxes = (boxes) =>
	Object.entries(DAY_BOXES)
		.map(([field, label]) => `${label} ${boxes[field] === true ? "yes" : "no"}`)
		.join(", ");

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
	if (Object.keys(sent).some((field) => (stored?.[field] === true) !== sent[field])) {
		throw new NetsuiteError(
			`NetSuite filed absence ${id} and notified the approver, but not as asked: it holds ${describeBoxes(stored ?? {})}; the request was ${describeBoxes(sent)}. Fix it in NetSuite.`,
		);
	}
	const days = Number(stored.custrecord_ct_hr_ext_days_dur);
	return stored.custrecord_ct_hr_ext_days_dur !== null && Number.isFinite(days) && days > 0 ? days : null;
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
