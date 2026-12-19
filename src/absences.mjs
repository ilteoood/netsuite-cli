import { SIGNED_IN_EMPLOYEE } from "./employee.mjs";
import { NetsuiteError, UsageError } from "./errors.mjs";
import { APPROVAL_REQUESTED, APPROVAL_STATUSES, CANCELLED, LEAVE_TYPES, labelOf } from "./labels.mjs";
import { weekStartOf } from "./schedule.mjs";

const ABSENCE_RECORD = "customrecord_ct_hr_extendedtimeentry";

const ABSENCE_PERIOD_COLUMNS =
	"TO_CHAR(custrecord_ct_hr_absencestartdate2, 'YYYY-MM-DD') AS startdate, TO_CHAR(custrecord_ct_hr_absenceenddate2, 'YYYY-MM-DD') AS enddate, custrecord_ct_hr_approvalstatus, custrecord_ct_hr_ext_days_dur, custrecord_ct_hr_ext_hours_dur";

const ABSENCE_COLUMNS = `id, custrecord_ct_hr_ext_leaveabsencetype, ${ABSENCE_PERIOD_COLUMNS}`;

const ABSENCE_COLUMNS_WITHOUT_LEAVE_TYPE = `id, ${ABSENCE_PERIOD_COLUMNS}`;

export const ABSENCE_QUERY = `SELECT ${ABSENCE_COLUMNS} FROM ${ABSENCE_RECORD} WHERE custrecord_ct_hr_lap_employeeid IN (${SIGNED_IN_EMPLOYEE})`;

export const TEAM_ABSENCE_QUERY = (types) =>
	`SELECT ${types ? ABSENCE_COLUMNS : ABSENCE_COLUMNS_WITHOUT_LEAVE_TYPE}, BUILTIN.DF(custrecord_ct_hr_lap_employeeid) AS employee FROM ${ABSENCE_RECORD} WHERE custrecord_ct_hr_lap_employeeid NOT IN (${SIGNED_IN_EMPLOYEE})`;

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

export const employeeAbsences = async (client, employeeId) =>
	(await client.suiteql(EMPLOYEE_ABSENCES_QUERY(employeeId))).map(toAbsence);

const toTeamAbsence = (types) => (row) => {
	const { typeId, typeLabel, ...absence } = toAbsence(row);
	return { employee: String(row.employee ?? ""), ...(types ? { typeId, typeLabel } : {}), ...absence };
};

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

export const listTeamAbsences = async (client, { from, to, types = false }) => {
	const rows = await client.suiteql(TEAM_ABSENCE_QUERY(types));
	return rows
		.map(toTeamAbsence(types))
		.filter(overlapping({ from, to }))
		.sort(
			(left, right) => left.startDate.localeCompare(right.startDate) || left.employee.localeCompare(right.employee),
		);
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
