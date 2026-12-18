import { UsageError } from "./errors.mjs";

export const LEAVE_TYPES = {
	83: "Adoptive Leave",
	84: "Annual Leave",
	85: "Bank Holiday",
	92: "Jury Service",
	93: "Long Service Leave",
	94: "Marriage Leave",
	95: "Maternity",
	96: "Parental Leave",
	98: "Paternity",
	99: "Sabbatical Paid",
	100: "Sick Leave",
	101: "Special Leave",
	102: "Training",
	103: "Unpaid Leave",
	183: "Open Source Leave",
	184: "Compassionate Leave",
	234: "Conference Allowance Days",
	242: "Event Leave",
	247: "Study Leave",
	250: "Carers Leave",
	251: "Ex-Festività (IT)",
	252: "Rol (IT)",
	254: "Sabbatical Unpaid",
};

export const ANNUAL_LEAVE_TYPE = "84";
export const BANK_HOLIDAY_TYPE = "85";

export const APPROVAL_STATUSES = {
	1: "Approved",
	2: "Approval Requested",
	3: "Rejected",
	4: "Cancel Requested",
	5: "Cancelled",
	6: "Request Incomplete",
};

export const APPROVED = "1";
export const APPROVAL_REQUESTED = "2";
export const CANCEL_REQUESTED = "4";
export const CANCELLED = "5";

export const ACTIVITY_ITEMS = {
	71: "Solution Delivery",
};

export const labelOf = (table, id) => table[id] ?? String(id);

const describe = (entries) => entries.map(([id, label]) => `${id} ${label}`).join(", ");

const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const resolveFrom = (table, value, what) => {
	const requested = fold(String(value ?? "").trim());
	const matches = Object.entries(table).filter(([, label]) => requested && fold(label).includes(requested));
	if (matches.length === 1) {
		const [id, label] = matches[0];
		return { id, name: label };
	}
	if (matches.length > 1)
		throw new UsageError(`"${value}" matches several ${what}s: ${describe(matches)}; use a longer name`);
	throw new UsageError(`unknown ${what} "${value}"; available: ${describe(Object.entries(table))}`);
};

const resolveIdOrName = (table, value, what) => {
	const text = String(value ?? "").trim();
	if (/^\d+$/.test(text)) return { id: text, name: labelOf(table, text) };
	return resolveFrom(table, text, what);
};

export const resolveLeaveType = (value) => resolveIdOrName(LEAVE_TYPES, value, "leave type");

export const resolveActivity = (value) => resolveIdOrName(ACTIVITY_ITEMS, value, "activity");
