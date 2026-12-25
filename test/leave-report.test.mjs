import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RESOLVE_PATH } from "../src/client.mjs";
import { NetsuiteError, UsageError } from "../src/errors.mjs";
import { BALANCE_JOB, datePatternOf, fetchLeaveReport, toReport } from "../src/leave-report.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/leave-report.json", import.meta.url), "utf8"));
const backend = "/app/site/hosting/scriptlet.nl?script=491&deploy=1&compid=123456";
const refusal = (pattern) => ({
	error: true,
	errMessage: `Invalid date value 2026-12-04 (must match ${pattern})`,
	funcResponse: {},
});

const fakeClient = (answers, { resolved = { result: backend, id: 1 } } = {}) => {
	const posts = [];
	const client = {
		suiteql: async () => [{ employee: "4242" }],
		form: async (path, fields) => {
			posts.push({ path, fields });
			if (path === RESOLVE_PATH && resolved instanceof Error) throw resolved;
			if (path === RESOLVE_PATH) return JSON.stringify(resolved);
			const next = answers.shift();
			assert.ok(next !== undefined, `unexpected post to ${path}`);
			if (next instanceof Error) throw next;
			return typeof next === "string" ? next : JSON.stringify(next);
		},
	};
	return { client, posts };
};

const instructionsOf = (post) => JSON.parse(post.fields.instructions);
const report = (funcResponse = fixture().funcResponse, pattern = "d/M/yyyy") => toReport(funcResponse, { pattern });
const changed = (change) => {
	const { funcResponse } = fixture();
	change(funcResponse.rawData.calculations);
	return funcResponse;
};
const rejectsWith = (run, fragment, type = NetsuiteError) =>
	assert.rejects(run, (error) => {
		assert.ok(error instanceof type, `${error.name}: ${error.message}`);
		assert.ok(`${error.message} ${error.detail ?? ""}`.includes(fragment), error.message);
		return true;
	});
const throwsWith = (run, fragment) =>
	assert.throws(run, (error) => error instanceof NetsuiteError && error.message.includes(fragment));

test("toReport maps one row per pot, the annual leave first", () => {
	assert.deepStrictEqual(report(), [
		{
			name: "Annual Leave",
			kind: "annual",
			periodStart: "2026-01-01",
			periodEnd: "2026-12-31",
			unit: "days",
			entitlement: 28,
			broughtForward: 4,
			taken: 15,
			booked: 5,
			available: 8,
			availableToDate: 5.9,
			entitlementToDate: 25.9,
		},
		{
			name: "Ex-Festivita (IT)",
			kind: "advanced",
			periodStart: "2026-01-01",
			periodEnd: "2026-12-31",
			unit: "days",
			entitlement: 4,
			broughtForward: 0,
			taken: 1.5,
			booked: 0,
			available: 2.5,
			availableToDate: 2.2,
			entitlementToDate: 3.7,
		},
		{
			name: "Training Leave",
			kind: "advanced",
			periodStart: "2026-01-01",
			periodEnd: "2026-12-31",
			unit: "days",
			entitlement: 5,
			broughtForward: 0,
			taken: 0,
			booked: 0,
			available: 5,
			availableToDate: 5,
			entitlementToDate: 5,
		},
	]);
});

test("toReport reads the period in the date format of the account", () => {
	const monthFirst = changed((calculations) => {
		calculations.splice(0, 2);
		Object.assign(calculations[0].source, { periodStart: "1/15/2026", periodEnd: "1/14/2027" });
	});
	const [annual] = report(monthFirst, "M/d/yyyy");
	assert.deepStrictEqual([annual.periodStart, annual.periodEnd], ["2026-01-15", "2027-01-14"]);
	throwsWith(() => report(monthFirst), 'returned "1/15/2026" as the start of Annual Leave');
});

test("toReport marks a pot counted in hours and leaves a missing period open", () => {
	const [, hours] = report(
		changed((calculations) => {
			calculations[0].isHours = true;
			calculations[0].description = "Ex-Festivita (IT)";
		}),
	);
	assert.deepStrictEqual(
		[hours.name, hours.unit, hours.periodStart, hours.periodEnd],
		["Ex-Festivita (IT)", "hours", null, null],
	);
});

test("toReport fails instead of printing a table it cannot trust", () => {
	for (const [change, fragment] of [
		[(calculations) => delete calculations[0].totalAvailable, 'no number as "totalAvailable" of Ex-Festivita (IT)'],
		[(calculations) => Object.assign(calculations[2], { taken: "many" }), 'no number as "taken" of Annual Leave'],
		[(calculations) => Object.assign(calculations[1], { leaveSourceType: 7 }), "unknown kind (leaveSourceType 7)"],
		[(calculations) => delete calculations[1].source.advanceTemplateName, "a pot without a name"],
		[(calculations) => Object.assign(calculations[1], { leaveSourceType: "constructor" }), "unknown kind"],
		[(calculations) => delete calculations[0].isHours, 'no unit ("isHours") for Ex-Festivita (IT)'],
		[(calculations) => Object.assign(calculations[2], { isHours: "T" }), 'no unit ("isHours") for Annual Leave'],
		[
			(calculations) => Object.assign(calculations[2].source, { periodStart: "1/1/26" }),
			'returned "1/1/26" as the start of Annual Leave',
		],
	]) {
		throwsWith(() => report(changed(change)), fragment);
	}
	throwsWith(() => report({ rawData: {} }), "returned no pots");
});

test("toReport reads the cycle of a template pot from its description, not the start of the template", () => {
	const { calculations } = fixture().funcResponse.rawData;
	assert.deepStrictEqual(
		[calculations[1].source.columns.custrecord_ct_hr_leave_allw__adv_tmp_str, report()[2].periodStart],
		["1/1/2025", "2026-01-01"],
	);
});

test("toReport reads the period of a pot whose name holds a colon", () => {
	const [, pot] = report(
		changed((calculations) => {
			calculations[0].source.advanceTemplateName = "Training: Italy";
			calculations[0].description = "Training: Italy: 1/7/2026 - 30/6/2027";
		}),
	);
	assert.deepStrictEqual([pot.name, pot.periodStart, pot.periodEnd], ["Training: Italy", "2026-07-01", "2027-06-30"]);
});

test("datePatternOf widens the year and refuses a format it cannot write", () => {
	assert.deepStrictEqual(["d/M/yy", "MM/dd/yyyy", "dd.MM.yy", "yyyy M d"].map(datePatternOf), [
		"d/M/yyyy",
		"MM/dd/yyyy",
		"dd.MM.yyyy",
		"yyyy M d",
	]);
	for (const pattern of ["EEE d/M/yy", "d-MMM-yyyy", "d/M", "d/M/yy yy", "dd/d/M/yyyy"]) {
		throwsWith(() => datePatternOf(pattern), `wants its dates as "${pattern}"`);
	}
});

test("fetchLeaveReport learns the date format from the refusal of an ISO date", async () => {
	const { client, posts } = fakeClient([refusal("d/M/yy"), fixture()]);

	const result = await fetchLeaveReport(client, { date: "2026-12-04" });

	assert.deepStrictEqual(
		{
			date: result.date,
			pots: result.pots.map((pot) => pot.name),
			paths: posts.map((post) => post.path),
			lookup: { ...posts[0].fields, jrparams: JSON.parse(posts[0].fields.jrparams) },
			passback: posts[1].fields.passback,
			token: /^BGR_\d+$/.test(posts[1].fields.token),
			instructions: posts.slice(1).map(instructionsOf),
		},
		{
			date: "2026-12-04",
			pots: ["Annual Leave", "Ex-Festivita (IT)", "Training Leave"],
			paths: [RESOLVE_PATH, backend, backend],
			lookup: {
				jrid: "1",
				jrmethod: "remoteObject.resolveURL",
				jrparams: [
					"SUITELET",
					"customscript_ct_hr_sl__back_runner__lv_r",
					"customdeploy_ct_hr_sl__back_runner__lv_r",
					null,
				],
			},
			passback: "{}",
			token: true,
			instructions: ["2026-12-04", "4/12/2026"].map((requestDate) => ({
				sFunction: "ct.hr.leaveReport.fetchEmployeeBalance",
				aParams: [{ employeeId: "4242", requestDate, showExpiredAdjustments: false }],
			})),
		},
	);
	assert.strictEqual(BALANCE_JOB, "ct.hr.leaveReport.fetchEmployeeBalance");
});

test("fetchLeaveReport writes the date month first on an account that wants it so", async () => {
	const answer = fixture();
	const [, , annual] = answer.funcResponse.rawData.calculations;
	Object.assign(annual.source, { periodStart: "1/1/2026", periodEnd: "12/31/2026" });
	for (const calculation of answer.funcResponse.rawData.calculations.slice(0, 2)) {
		calculation.description = calculation.description.replace("31/12/2026", "12/31/2026");
	}
	const { client, posts } = fakeClient([refusal("M/d/yy"), answer]);

	const { pots } = await fetchLeaveReport(client, { date: "2026-12-04" });

	assert.deepStrictEqual(
		[instructionsOf(posts[2]).aParams[0].requestDate, ...pots.map((pot) => pot.periodEnd)],
		["12/4/2026", "2026-12-31", "2026-12-31", "2026-12-31"],
	);
});

test("fetchLeaveReport asks once on an account whose date format is ISO", async () => {
	const answer = fixture();
	for (const calculation of answer.funcResponse.rawData.calculations) {
		calculation.description = calculation.description.replace("1/1/2026 - 31/12/2026", "2026-1-1 - 2026-12-31");
		if (calculation.source.periodStart) {
			Object.assign(calculation.source, { periodStart: "2026-1-1", periodEnd: "2026-12-31" });
		}
	}
	const { client, posts } = fakeClient([answer]);

	const { pots } = await fetchLeaveReport(client, { date: "2026-12-04" });

	assert.deepStrictEqual(
		[posts.length, ...pots.map((pot) => pot.periodStart)],
		[2, "2026-01-01", "2026-01-01", "2026-01-01"],
	);
});

test("fetchLeaveReport reports what the backend refused", async () => {
	const denied = { error: true, errMessage: "You do not have access to this employee", funcResponse: {} };
	await rejectsWith(
		fetchLeaveReport(fakeClient([denied]).client, { date: "2026-12-04" }),
		"refused the request. You do not have access to this employee",
	);
	await rejectsWith(
		fetchLeaveReport(fakeClient([refusal("d/M/yy"), refusal("d/M/yy")]).client, { date: "2026-12-04" }),
		"Invalid date value",
	);
	await rejectsWith(
		fetchLeaveReport(fakeClient([refusal("EEE d/M/yy")]).client, { date: "2026-12-04" }),
		'wants its dates as "EEE d/M/yy"',
	);
	await rejectsWith(
		fetchLeaveReport(fakeClient(["<html>Notice</html>"]).client, { date: "2026-12-04" }),
		"backend answered with something that is not JSON",
	);
});

test("fetchLeaveReport says the report is not available only when the address lookup does not resolve", async () => {
	const failure = () =>
		new NetsuiteError("NetSuite POST failed with HTTP 500.", { status: 500, detail: "<!DOCTYPE html>" });
	for (const resolved of [failure(), { result: null, id: 1 }, { result: "@elsewhere.example/scriptlet.nl", id: 1 }]) {
		const { client } = fakeClient([], { resolved });
		await rejectsWith(fetchLeaveReport(client, { date: "2026-12-04" }), "not available on this account");
	}
	const forbidden = new NetsuiteError("NetSuite POST failed with HTTP 403.", { status: 403 });
	await rejectsWith(
		fetchLeaveReport(fakeClient([], { resolved: forbidden }).client, { date: "2026-12-04" }),
		"HTTP 403",
	);
});

test("fetchLeaveReport keeps a failure of the backend as it is", async () => {
	const failure = new NetsuiteError("NetSuite POST failed with HTTP 500.", { status: 500, detail: "<!DOCTYPE html>" });
	await assert.rejects(fetchLeaveReport(fakeClient([failure]).client, { date: "2026-12-04" }), (error) => {
		assert.deepStrictEqual(
			[error.message, error.status, error.detail],
			["NetSuite POST failed with HTTP 500.", 500, "<!DOCTYPE html>"],
		);
		return true;
	});
});

test("fetchLeaveReport refuses a date that is not on the calendar before any request", async () => {
	const { client, posts } = fakeClient([]);
	await rejectsWith(fetchLeaveReport(client, { date: "2026-02-30" }), "2026-02-30 is not a date", UsageError);
	assert.deepStrictEqual(posts, []);
});
