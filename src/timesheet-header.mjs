import { SIGNED_IN_EMPLOYEE } from "./employee.mjs";
import { UsageError } from "./errors.mjs";

export const readWeekHeader = async (client, weekStart) => {
	const timesheets = await client.suiteql(
		`SELECT id, employee, custrecord_timesheetsubmitted FROM timesheet WHERE startdate = TO_DATE('${weekStart}', 'YYYY-MM-DD') AND employee IN (${SIGNED_IN_EMPLOYEE})`,
	);
	if (timesheets.length === 0) {
		throw new UsageError(
			`No timesheet exists for the week starting ${weekStart}. NetSuite pre-creates every week, so ${weekStart} is probably not a Monday.`,
		);
	}
	if (timesheets.length > 1) {
		throw new UsageError(
			`The week starting ${weekStart} has several timesheets for the signed-in employee (${timesheets.map((row) => row.id).join(", ")}), so the CLI cannot choose one.`,
		);
	}
	const [timesheet] = timesheets;
	return {
		timesheetId: String(timesheet.id),
		employeeId: String(timesheet.employee),
		alreadySubmitted: timesheet.custrecord_timesheetsubmitted === "T",
	};
};
