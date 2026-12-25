import { UsageError } from "./errors.mjs";
import { weekStartOf } from "./schedule.mjs";

export const SIGNED_IN_EMPLOYEE = "BUILTIN.NAMED_GROUP('employee', 'me')";

export const EMPLOYEE_ID_QUERY = (weekStart) =>
	`SELECT employee FROM timesheet WHERE startdate = TO_DATE('${weekStart}', 'YYYY-MM-DD') AND employee IN (${SIGNED_IN_EMPLOYEE})`;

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
