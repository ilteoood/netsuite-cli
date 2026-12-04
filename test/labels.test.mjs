import assert from "node:assert/strict";
import { test } from "node:test";
import { UsageError } from "../src/errors.mjs";
import { ACTIVITY_ITEMS, APPROVAL_STATUSES, LEAVE_TYPES, labelOf, resolveLeaveType } from "../src/labels.mjs";

test("labelOf reads the table and falls back to the raw id", () => {
	assert.deepStrictEqual(
		{
			leaveType: labelOf(LEAVE_TYPES, "84"),
			approvalStatus: labelOf(APPROVAL_STATUSES, 5),
			activityItem: labelOf(ACTIVITY_ITEMS, "71"),
			unknownLeaveType: labelOf(LEAVE_TYPES, "999"),
			unknownApprovalStatus: labelOf(APPROVAL_STATUSES, 9),
		},
		{
			leaveType: "Annual Leave",
			approvalStatus: "Cancelled",
			activityItem: "Solution Delivery",
			unknownLeaveType: "999",
			unknownApprovalStatus: "9",
		},
	);
});

test("the label tables hold the account's own enums", () => {
	assert.deepStrictEqual(
		{ leaveTypes: LEAVE_TYPES, approvalStatuses: APPROVAL_STATUSES, activityItems: ACTIVITY_ITEMS },
		{
			leaveTypes: {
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
			},
			approvalStatuses: {
				1: "Approved",
				2: "Approval Requested",
				3: "Rejected",
				4: "Cancel Requested",
				5: "Cancelled",
				6: "Request Incomplete",
			},
			activityItems: { 71: "Solution Delivery" },
		},
	);
});

test("resolveLeaveType matches a label case-insensitively by substring", () => {
	assert.deepStrictEqual(
		[resolveLeaveType("annual"), resolveLeaveType("  BANK  "), resolveLeaveType("rol")],
		[
			{ id: "84", name: "Annual Leave" },
			{ id: "85", name: "Bank Holiday" },
			{ id: "252", name: "Rol (IT)" },
		],
	);
});

test("resolveLeaveType matches a label with or without its accents", () => {
	assert.deepStrictEqual(
		[resolveLeaveType("ex-festivita"), resolveLeaveType("Ex-Festività"), resolveLeaveType("FESTIVITÀ (it)")],
		[
			{ id: "251", name: "Ex-Festività (IT)" },
			{ id: "251", name: "Ex-Festività (IT)" },
			{ id: "251", name: "Ex-Festività (IT)" },
		],
	);
});

test("resolveLeaveType takes a number as the id, known to the table or not", () => {
	assert.deepStrictEqual(
		[resolveLeaveType("251"), resolveLeaveType(" 184 "), resolveLeaveType(999)],
		[
			{ id: "251", name: "Ex-Festività (IT)" },
			{ id: "184", name: "Compassionate Leave" },
			{ id: "999", name: "999" },
		],
	);
});

test("resolveLeaveType refuses an ambiguous name and lists the candidates", () => {
	assert.throws(
		() => resolveLeaveType("leave"),
		(error) =>
			error instanceof UsageError &&
			error.message.includes("84 Annual Leave") &&
			error.message.includes("184 Compassionate Leave") &&
			error.message.includes("242 Event Leave"),
	);
});

test("resolveLeaveType refuses an unknown name and lists what is available", () => {
	assert.throws(
		() => resolveLeaveType("gardening"),
		(error) =>
			error instanceof UsageError && error.message.includes("available") && error.message.includes("252 Rol (IT)"),
	);
});

test("resolveLeaveType refuses an empty name instead of matching everything", () => {
	assert.throws(
		() => resolveLeaveType(""),
		(error) => error instanceof UsageError && error.message.includes("available"),
	);
});
