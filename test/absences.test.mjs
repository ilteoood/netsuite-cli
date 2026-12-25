import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ABSENCE_QUERY,
	cancelAbsence,
	createAbsence,
	EMPLOYEE_ABSENCE_QUERY,
	listAbsences,
	listTeamAbsences,
	workflowButtonsOf,
} from "../src/absences.mjs";
import { RESOLVE_PATH } from "../src/client.mjs";
import { currentEmployeeId } from "../src/employee.mjs";
import { NetsuiteError, UsageError } from "../src/errors.mjs";
import { weekStartOf } from "../src/schedule.mjs";

const from = "2026-11-10";

const absenceRow = (overrides = {}) => ({
	id: "10",
	custrecord_ct_hr_ext_leaveabsencetype: "84",
	startdate: "2026-12-28",
	enddate: "2026-12-31",
	custrecord_ct_hr_approvalstatus: "2",
	custrecord_ct_hr_ext_days_dur: 4,
	custrecord_ct_hr_ext_hours_dur: 32,
	...overrides,
});

const clientReturning = (rows) => {
	const queries = [];
	return {
		queries,
		suiteql: async (query) => {
			queries.push(query);
			return rows;
		},
	};
};

test("listAbsences maps a SuiteQL row to the table shape", async () => {
	const rows = await listAbsences(clientReturning([absenceRow()]), { from, to: null });
	assert.deepStrictEqual(rows, [
		{
			id: "10",
			typeId: "84",
			typeLabel: "Annual Leave",
			startDate: "2026-12-28",
			endDate: "2026-12-31",
			statusId: "2",
			statusLabel: "Approval Requested",
			days: 4,
			hours: 32,
		},
	]);
});

test("listAbsences drops cancelled rows and rows that already ended", async () => {
	const rows = await listAbsences(
		clientReturning([
			absenceRow({ id: "10" }),
			absenceRow({ id: "11", custrecord_ct_hr_approvalstatus: "5" }),
			absenceRow({ id: "12", enddate: "2026-11-09" }),
			absenceRow({ id: "13", startdate: "2026-11-10", enddate: "2026-11-10" }),
		]),
		{ from, to: null },
	);
	assert.deepStrictEqual(
		rows.map((row) => row.id),
		["13", "10"],
	);
});

test("listAbsences keeps the rows that overlap a bounded range", async () => {
	const rows = await listAbsences(
		clientReturning([
			absenceRow({ id: "30", startdate: "2025-12-26", enddate: "2026-01-01" }),
			absenceRow({ id: "31", startdate: "2026-06-18", enddate: "2026-06-19" }),
			absenceRow({ id: "32", startdate: "2026-12-31", enddate: "2027-01-04" }),
			absenceRow({ id: "33", startdate: "2025-12-24", enddate: "2025-12-24" }),
			absenceRow({ id: "34", startdate: "2027-01-05", enddate: "2027-01-05" }),
		]),
		{ from: "2026-01-01", to: "2026-12-31" },
	);
	assert.deepStrictEqual(
		rows.map((row) => row.id),
		["30", "31", "32"],
	);
});

test("listAbsences sorts the rows by start date, soonest first", async () => {
	const rows = await listAbsences(
		clientReturning([
			absenceRow({ id: "20", startdate: "2026-12-28", enddate: "2026-12-31" }),
			absenceRow({ id: "21", startdate: "2026-11-16", enddate: "2026-11-16" }),
			absenceRow({ id: "22", startdate: "2026-11-20", enddate: "2026-11-20" }),
		]),
		{ from, to: null },
	);
	assert.deepStrictEqual(
		rows.map((row) => row.id),
		["21", "22", "20"],
	);
});

test("listAbsences reads the entries with one SuiteQL query", async () => {
	const client = clientReturning([]);
	await listAbsences(client, { from, to: null });

	assert.deepStrictEqual(
		{
			queries: client.queries,
			readsFromTheTimeEntryTable: /FROM customrecord_ct_hr_extendedtimeentry/.test(client.queries[0]),
			selectsEveryField: [
				"custrecord_ct_hr_ext_leaveabsencetype",
				"custrecord_ct_hr_absencestartdate2",
				"custrecord_ct_hr_absenceenddate2",
				"custrecord_ct_hr_approvalstatus",
				"custrecord_ct_hr_ext_days_dur",
				"custrecord_ct_hr_ext_hours_dur",
			].map((field) => new RegExp(field).test(client.queries[0])),
			hasNoIdFilter: !/WHERE id/.test(client.queries[0]),
			readsOnlyTheSignedInEmployee: client.queries[0].endsWith(
				"WHERE custrecord_ct_hr_lap_employeeid IN (BUILTIN.NAMED_GROUP('employee', 'me'))",
			),
		},
		{
			queries: [ABSENCE_QUERY],
			readsFromTheTimeEntryTable: true,
			selectsEveryField: [true, true, true, true, true, true],
			hasNoIdFilter: true,
			readsOnlyTheSignedInEmployee: true,
		},
	);
});

const teamRow = ({ employee, ...overrides }) => ({ ...absenceRow(overrides), employee });

test("listTeamAbsences reads the other employees with their leave type", async () => {
	const client = clientReturning([teamRow({ id: "41", employee: "Ada Example" })]);
	const rows = await listTeamAbsences(client, { from, to: null });

	assert.deepStrictEqual(
		{ queries: client.queries, rows },
		{
			queries: [
				`SELECT id, custrecord_ct_hr_ext_leaveabsencetype, TO_CHAR(custrecord_ct_hr_absencestartdate2, 'YYYY-MM-DD') AS startdate, TO_CHAR(custrecord_ct_hr_absenceenddate2, 'YYYY-MM-DD') AS enddate, custrecord_ct_hr_approvalstatus, custrecord_ct_hr_ext_days_dur, custrecord_ct_hr_ext_hours_dur, BUILTIN.DF(custrecord_ct_hr_lap_employeeid) AS employee FROM customrecord_ct_hr_extendedtimeentry WHERE custrecord_ct_hr_lap_employeeid NOT IN (BUILTIN.NAMED_GROUP('employee', 'me')) AND custrecord_ct_hr_approvalstatus != '5' AND custrecord_ct_hr_absenceenddate2 >= TO_DATE('${from}', 'YYYY-MM-DD')`,
			],
			rows: [
				{
					employee: "Ada Example",
					id: "41",
					typeId: "84",
					typeLabel: "Annual Leave",
					startDate: "2026-12-28",
					endDate: "2026-12-31",
					statusId: "2",
					statusLabel: "Approval Requested",
					days: 4,
					hours: 32,
				},
			],
		},
	);
});

test("listTeamAbsences asks NetSuite for the rows that start by the end of a bounded range", async () => {
	const client = clientReturning([]);
	await listTeamAbsences(client, { from, to: "2027-01-31" });

	assert.ok(
		client.queries[0].endsWith(
			`AND custrecord_ct_hr_absenceenddate2 >= TO_DATE('${from}', 'YYYY-MM-DD') AND custrecord_ct_hr_absencestartdate2 <= TO_DATE('2027-01-31', 'YYYY-MM-DD')`,
		),
	);
});

test("listTeamAbsences sorts by start date and then by employee", async () => {
	const rows = await listTeamAbsences(
		clientReturning([
			teamRow({ id: "50", employee: "Cy Example", startdate: "2026-12-01", enddate: "2026-12-02" }),
			teamRow({ id: "51", employee: "Ben Example", startdate: "2026-11-20", enddate: "2026-11-20" }),
			teamRow({ id: "52", employee: "Ada Example", startdate: "2026-12-01", enddate: "2026-12-01" }),
		]),
		{ from, to: null },
	);
	assert.deepStrictEqual(
		rows.map((row) => row.id),
		["51", "52", "50"],
	);
});

test("an Ex-Festività row lists under its name", async () => {
	const [row] = await listAbsences(clientReturning([absenceRow({ custrecord_ct_hr_ext_leaveabsencetype: "251" })]), {
		from,
		to: null,
	});

	assert.deepStrictEqual(
		{ typeId: row.typeId, typeLabel: row.typeLabel },
		{ typeId: "251", typeLabel: "Ex-Festività (IT)" },
	);
});

test("an id that is not in the label table prints as the id", async () => {
	const [row] = await listAbsences(
		clientReturning([
			absenceRow({ custrecord_ct_hr_ext_leaveabsencetype: "999", custrecord_ct_hr_approvalstatus: "9" }),
		]),
		{ from, to: null },
	);

	assert.deepStrictEqual(
		{ typeLabel: row.typeLabel, statusLabel: row.statusLabel },
		{ typeLabel: "999", statusLabel: "9" },
	);
});

const ABSENCE_PATH = "/services/rest/record/v1/customrecord_ct_hr_extendedtimeentry";

const writeClient = ({
	absences = [],
	employees = [{ employee: "4242" }],
	location = `${ABSENCE_PATH}/9001`,
	stored,
} = {}) => {
	const calls = { queries: [], posts: [], reads: [] };
	return {
		calls,
		request: async (path) => {
			calls.reads.push(path);
			if (stored instanceof Error) throw stored;
			return stored ?? { ...calls.posts[0].body, custrecord_ct_hr_ext_days_dur: 0.5 };
		},
		suiteql: async (query) => {
			calls.queries.push(query);
			return query.includes("FROM timesheet") ? employees : absences;
		},
		requestRaw: async (path, options) => {
			calls.posts.push({ path, ...options });
			return { status: 204, headers: new Headers(location ? { location } : {}), body: null };
		},
	};
};

const request = {
	typeId: "84",
	typeLabel: "Annual Leave",
	startDate: "2027-04-14",
	endDate: "2027-04-14",
	memo: "Family trip",
};

test("createAbsence posts the verified payload with the composed reference", async () => {
	const client = writeClient();

	const created = await createAbsence(client, request);

	assert.deepStrictEqual(
		{
			created,
			postCount: client.calls.posts.length,
			path: client.calls.posts[0].path,
			method: client.calls.posts[0].method,
			body: client.calls.posts[0].body,
		},
		{
			created: { id: "9001", reference: "Annual Leave 2027-04-14 → 2027-04-14" },
			postCount: 1,
			path: ABSENCE_PATH,
			method: "POST",
			body: {
				name: "Annual Leave 2027-04-14 → 2027-04-14",
				custrecord_ct_hr_lap_employeeid: { id: "4242" },
				custrecord_ct_hr_ext_leaveabsencetype: { id: "84" },
				custrecord_ct_hr_absencestartdate2: "2027-04-14",
				custrecord_ct_hr_absenceenddate2: "2027-04-14",
				custrecord_ct_hr_memo2: "Family trip",
				custrecord_ct_hr_approvalstatus: { id: "2" },
				custrecord_ct_hr_islapsubmitted: true,
			},
		},
	);
});

test("createAbsence uses an explicit reference verbatim and defaults the end date", async () => {
	const client = writeClient();

	const created = await createAbsence(client, { ...request, reference: "Easter break", endDate: undefined });

	assert.deepStrictEqual(
		{
			reference: created.reference,
			name: client.calls.posts[0].body.name,
			endDate: client.calls.posts[0].body.custrecord_ct_hr_absenceenddate2,
		},
		{ reference: "Easter break", name: "Easter break", endDate: "2027-04-14" },
	);
});

const boxesOf = (body) =>
	["start", "end"].flatMap((day) =>
		["full", "half"].map((part) => body[`custrecord_ct_hr_ext${day}date${part}dayabs`]),
	);

test("createAbsence sends no day boxes and reads nothing back for whole days", async () => {
	const client = writeClient();

	const created = await createAbsence(client, { ...request, endDate: "2027-04-16" });

	assert.deepStrictEqual(
		{ created, boxes: boxesOf(client.calls.posts[0].body), reads: client.calls.reads },
		{
			created: { id: "9001", reference: "Annual Leave 2027-04-14 → 2027-04-16" },
			boxes: [undefined, undefined, undefined, undefined],
			reads: [],
		},
	);
});

test("createAbsence files a half day the way the absence form stores it", async () => {
	const filed = [];
	for (const flags of [
		{ halfStart: true },
		{ halfEnd: true },
		{ halfStart: true, halfEnd: true },
		{ endDate: "2027-04-16", halfStart: true },
		{ endDate: "2027-04-16", halfEnd: true },
		{ endDate: "2027-04-16", halfStart: true, halfEnd: true },
	]) {
		const client = writeClient();
		const created = await createAbsence(client, { ...request, ...flags });
		filed.push([created.reference, ...boxesOf(client.calls.posts[0].body)]);
	}

	assert.deepStrictEqual(filed, [
		["Annual Leave 2027-04-14 (half day)", false, true, false, false],
		["Annual Leave 2027-04-14 (half day)", false, true, false, false],
		["Annual Leave 2027-04-14 (half day)", false, true, false, false],
		["Annual Leave 2027-04-14 (half day) → 2027-04-16", false, true, true, false],
		["Annual Leave 2027-04-14 → 2027-04-16 (half day)", true, false, false, true],
		["Annual Leave 2027-04-14 (half day) → 2027-04-16 (half day)", false, true, false, true],
	]);
});

test("createAbsence reads a half day back and returns the days NetSuite counted", async () => {
	const client = writeClient();

	const created = await createAbsence(client, { ...request, halfStart: true });
	const pending = await createAbsence(
		writeClient({
			stored: {
				custrecord_ct_hr_extstartdatehalfdayabs: true,
				custrecord_ct_hr_extstartdatefulldayabs: false,
				custrecord_ct_hr_ext_days_dur: null,
			},
		}),
		{ ...request, halfStart: true },
	);

	assert.deepStrictEqual(
		{ created, reads: client.calls.reads, pendingDays: pending.days },
		{
			created: { id: "9001", reference: "Annual Leave 2027-04-14 (half day)", days: 0.5 },
			reads: [`${ABSENCE_PATH}/9001`],
			pendingDays: null,
		},
	);
});

test("createAbsence returns 0 days as counted and an empty count as not counted yet", async () => {
	const halfDayStored = {
		custrecord_ct_hr_extstartdatehalfdayabs: true,
		custrecord_ct_hr_extstartdatefulldayabs: false,
	};
	const counted = async (days) =>
		(
			await createAbsence(writeClient({ stored: { ...halfDayStored, custrecord_ct_hr_ext_days_dur: days } }), {
				...request,
				halfStart: true,
			})
		).days;

	assert.deepStrictEqual(
		[await counted(0), await counted("0"), await counted(""), await counted(undefined), await counted("n/a")],
		[0, 0, null, null, null],
	);
});

test("createAbsence fails when NetSuite stored a half day as something else", async () => {
	const client = writeClient({
		stored: { custrecord_ct_hr_extstartdatefulldayabs: true, custrecord_ct_hr_extenddatefulldayabs: true },
	});

	await assert.rejects(createAbsence(client, { ...request, halfStart: true }), (error) => {
		assert.ok(error instanceof NetsuiteError);
		assert.strictEqual(
			error.message,
			"NetSuite filed absence 9001 and notified the approver, but not as asked (custrecord_ct_hr_extstartdatefulldayabs, custrecord_ct_hr_extstartdatehalfdayabs, custrecord_ct_hr_extenddatefulldayabs differ). Fix it in NetSuite.",
		);
		return true;
	});
	assert.strictEqual(client.calls.posts.length, 1);
});

test("createAbsence names the filed absence when it cannot be read back", async () => {
	const client = writeClient({ stored: new NetsuiteError("NetSuite GET failed with HTTP 403.", { status: 403 }) });

	await assert.rejects(
		createAbsence(client, { ...request, halfEnd: true }),
		(error) =>
			error instanceof NetsuiteError &&
			error.status === 403 &&
			error.message.includes("filed absence 9001 and notified the approver, but the CLI could not read it back"),
	);
});

test("createAbsence is a NetsuiteError when the create returns no Location header", async () => {
	const client = writeClient({ location: null });

	await assert.rejects(createAbsence(client, request), (error) => {
		assert.ok(error instanceof NetsuiteError);
		assert.match(error.message, /Location/);
		return true;
	});
});

test("createAbsence refuses a range that overlaps an existing entry before any post", async () => {
	const client = writeClient({ absences: [absenceRow({ startdate: "2027-04-10", enddate: "2027-04-14" })] });

	await assert.rejects(createAbsence(client, request), (error) => {
		assert.ok(error instanceof UsageError);
		assert.match(error.message, /Annual Leave 2027-04-10 → 2027-04-14 \(id 10\)/);
		return true;
	});
	assert.deepStrictEqual(
		{
			postCount: client.calls.posts.length,
			employeeFilter: /custrecord_ct_hr_lap_employeeid = '4242'/.test(client.calls.queries[1]),
		},
		{ postCount: 0, employeeFilter: true },
	);
});

test("createAbsence still sees an entry that ended in the past", async () => {
	const client = writeClient({
		absences: [absenceRow({ id: "31", startdate: "2020-03-01", enddate: "2020-03-05" })],
	});

	await assert.rejects(
		createAbsence(client, { ...request, startDate: "2020-03-05", endDate: "2020-03-06" }),
		(error) => error instanceof UsageError && /id 31/.test(error.message),
	);
	assert.strictEqual(client.calls.posts.length, 0);
});

test("createAbsence ignores a cancelled entry when checking overlaps", async () => {
	const client = writeClient({
		absences: [absenceRow({ custrecord_ct_hr_approvalstatus: "5" })],
	});

	const created = await createAbsence(client, request);

	assert.deepStrictEqual({ id: created.id, postCount: client.calls.posts.length }, { id: "9001", postCount: 1 });
});

test("createAbsence allows a range that starts the day after an existing one ends", async () => {
	const client = writeClient({ absences: [absenceRow({ startdate: "2027-04-01", enddate: "2027-04-13" })] });

	const created = await createAbsence(client, request);

	assert.deepStrictEqual({ id: created.id, postCount: client.calls.posts.length }, { id: "9001", postCount: 1 });
});

test("currentEmployeeId reads the employee of the current week's timesheet", async () => {
	const client = writeClient();

	assert.deepStrictEqual(
		{ employeeId: await currentEmployeeId(client), queries: client.calls.queries },
		{
			employeeId: "4242",
			queries: [
				`SELECT employee FROM timesheet WHERE startdate = TO_DATE('${weekStartOf()}', 'YYYY-MM-DD') AND employee IN (BUILTIN.NAMED_GROUP('employee', 'me'))`,
			],
		},
	);
});

test("currentEmployeeId fails when the current week has no timesheet", async () => {
	const client = writeClient({ employees: [] });

	await assert.rejects(currentEmployeeId(client), (error) => {
		assert.ok(error instanceof UsageError);
		assert.match(error.message, /No timesheet exists for the week starting/);
		return true;
	});
});

test("createAbsence refuses a range that ends before it starts", async () => {
	const client = clientReturning([absenceRow()]);

	await assert.rejects(
		createAbsence(client, { typeId: "84", startDate: "2027-04-14", endDate: "2027-04-13" }),
		(error) => {
			assert.ok(error instanceof UsageError);
			assert.match(error.message, /before the start date/);
			return true;
		},
	);
});

const SEP = "\u0005";
const PAGE_PATH = "/app/common/custom/custrecordentry.nl?rectype=257&id=10&compid=TEST";
const buttonsPage = (value) =>
	`<html><input name="workflowbuttons" id="workflowbuttons" type="hidden" onChange="f(this, 'workflowbuttons', '');" value="${value}"></html>`;
const cancelButtons = [
	"custpageworkflow247",
	"Cancel Request",
	"247",
	"9001",
	"custpageworkflow245",
	"Reinsert",
	"245",
	"9001",
];

const cancelClient = ({
	statuses = ["2", "5"],
	typeId = "84",
	page = buttonsPage(cancelButtons.join(SEP)),
	resolved,
} = {}) => {
	const calls = { queries: [], forms: [], pages: [] };
	const reads = [...statuses];
	return {
		calls,
		suiteql: async (query) => {
			calls.queries.push(query);
			if (query.includes("FROM timesheet")) return [{ employee: "4242" }];
			const status = reads.length > 1 ? reads.shift() : reads[0];
			if (status instanceof Error) throw status;
			return status === null
				? []
				: [absenceRow({ custrecord_ct_hr_approvalstatus: status, custrecord_ct_hr_ext_leaveabsencetype: typeId })];
		},
		form: async (path, fields) => {
			calls.forms.push({ path, fields });
			return resolved ?? JSON.stringify({ result: PAGE_PATH, id: 1 });
		},
		text: async (path) => {
			calls.pages.push(path);
			return page;
		},
	};
};

test("workflowButtonsOf reads the buttons of the hidden field, decoding entities", () => {
	const page = buttonsPage(
		["custpageworkflow1", "Cancel &amp; Notify", "11", "77", "custpageworkflow2", "Reinsert", "12", "77"].join(SEP),
	);

	assert.deepStrictEqual(workflowButtonsOf(page), [
		{ name: "custpageworkflow1", label: "Cancel & Notify", actionId: "11", instanceId: "77" },
		{ name: "custpageworkflow2", label: "Reinsert", actionId: "12", instanceId: "77" },
	]);
});

test("EMPLOYEE_ABSENCE_QUERY refuses an id that is not numeric", () => {
	assert.throws(() => EMPLOYEE_ABSENCE_QUERY("4242", "10 OR 1 = 1"), UsageError);
});

test("cancelAbsence says the button ran when the status cannot be read back", async () => {
	const unavailable = Object.assign(new Error("HTTP 503"), { status: 503 });

	await assert.rejects(
		cancelAbsence(cancelClient({ statuses: ["2", unavailable] }), { id: "10" }),
		(error) =>
			error instanceof NetsuiteError &&
			error.status === 503 &&
			error.detail === "HTTP 503" &&
			/ran "Cancel Request" on absence 10, but the CLI could not read the status back/.test(error.message),
	);
});

test("workflowButtonsOf finds no button on a page without the field or with an empty one", () => {
	assert.deepStrictEqual([workflowButtonsOf("<html></html>"), workflowButtonsOf(buttonsPage(""))], [[], []]);
});

test("cancelAbsence presses the cancel button of a pending request and reads the status back", async () => {
	const client = cancelClient();

	const outcome = await cancelAbsence(client, { id: "10" });

	const pressed = new URL(client.calls.pages[1], "https://example.invalid");
	assert.deepStrictEqual(
		{
			outcome,
			resolve: { path: client.calls.forms[0].path, params: JSON.parse(client.calls.forms[0].fields.jrparams) },
			pagesRead: client.calls.pages[0],
			pressed: {
				path: pressed.pathname,
				rectype: pressed.searchParams.get("rectype"),
				id: pressed.searchParams.get("id"),
				button: pressed.searchParams.get("workflowbutton"),
				instance: pressed.searchParams.get("workflowbuttoninstanceid"),
			},
			absenceQueries: client.calls.queries.filter((query) => query === EMPLOYEE_ABSENCE_QUERY("4242", "10")).length,
		},
		{
			outcome: {
				id: "10",
				reference: "Annual Leave 2026-12-28 → 2026-12-31",
				statusId: "5",
				statusLabel: "Cancelled",
				changed: true,
				button: "Cancel Request",
			},
			resolve: { path: RESOLVE_PATH, params: ["RECORD", "customrecord_ct_hr_extendedtimeentry", "10", null] },
			pagesRead: PAGE_PATH,
			pressed: {
				path: "/app/common/custom/custrecordentry.nl",
				rectype: "257",
				id: "10",
				button: "247",
				instance: "9001",
			},
			absenceQueries: 2,
		},
	);
});

test("cancelAbsence reports an approved absence that NetSuite sends back to the approver", async () => {
	const outcome = await cancelAbsence(cancelClient({ statuses: ["1", "4"] }), { id: "10" });

	assert.deepStrictEqual(
		{ statusLabel: outcome.statusLabel, changed: outcome.changed },
		{ statusLabel: "Cancel Requested", changed: true },
	);
});

test("cancelAbsence with dryRun names the button and presses nothing", async () => {
	const client = cancelClient({ statuses: ["1"] });

	const outcome = await cancelAbsence(client, { id: "10", dryRun: true });

	assert.deepStrictEqual(
		{ outcome, pages: client.calls.pages },
		{
			outcome: {
				id: "10",
				reference: "Annual Leave 2026-12-28 → 2026-12-31",
				statusId: "1",
				statusLabel: "Approved",
				changed: false,
				dryRun: true,
				button: "Cancel Request",
			},
			pages: [PAGE_PATH],
		},
	);
});

test("cancelAbsence leaves an absence that is already cancelled or awaiting its cancel alone", async () => {
	const cancelled = cancelClient({ statuses: ["5"] });
	const requested = cancelClient({ statuses: ["4"] });

	const outcomes = [await cancelAbsence(cancelled, { id: "10" }), await cancelAbsence(requested, { id: "10" })];

	assert.deepStrictEqual(
		{
			outcomes: outcomes.map(({ statusLabel, changed }) => ({ statusLabel, changed })),
			touched: [...cancelled.calls.forms, ...cancelled.calls.pages, ...requested.calls.forms, ...requested.calls.pages],
		},
		{
			outcomes: [
				{ statusLabel: "Cancelled", changed: false },
				{ statusLabel: "Cancel Requested", changed: false },
			],
			touched: [],
		},
	);
});

const refusedBeforeAnyPage = async (options, id, pattern) => {
	const client = cancelClient(options);
	await assert.rejects(cancelAbsence(client, { id }), (error) => {
		assert.ok(error instanceof UsageError);
		assert.match(error.message, pattern);
		return true;
	});
	assert.deepStrictEqual([...client.calls.forms, ...client.calls.pages], []);
	return client;
};

test("cancelAbsence refuses an id that is not a number before reading NetSuite", async () => {
	const client = await refusedBeforeAnyPage({}, "10; DROP", /numeric id/);
	assert.deepStrictEqual(client.calls.queries, []);
});

test("cancelAbsence refuses an absence the signed-in employee does not have", async () => {
	await refusedBeforeAnyPage({ statuses: [null] }, "10", /no absence with id 10/);
});

test("cancelAbsence refuses a company bank holiday and a rejected request", async () => {
	await refusedBeforeAnyPage({ statuses: ["1"], typeId: "85" }, "10", /Bank Holiday/);
	await refusedBeforeAnyPage({ statuses: ["3"] }, "10", /is Rejected, so there is nothing to cancel/);
});

test("cancelAbsence fails without pressing when the page offers no cancel button", async () => {
	const client = cancelClient({ page: buttonsPage(["custpageworkflow245", "Reinsert", "245", "9001"].join(SEP)) });

	await assert.rejects(cancelAbsence(client, { id: "10" }), (error) => {
		assert.ok(error instanceof NetsuiteError);
		assert.match(error.message, /no cancel button on absence 10 \(Approval Requested\); its buttons: "Reinsert"/);
		return true;
	});
	assert.strictEqual(client.calls.pages.length, 1);
});

test("cancelAbsence fails when the status has not changed after the press", async () => {
	const client = cancelClient({ statuses: ["2", "2"] });

	await assert.rejects(cancelAbsence(client, { id: "10" }), (error) => {
		assert.ok(error instanceof NetsuiteError);
		assert.match(error.message, /ran "Cancel Request" on absence 10, but it is still Approval Requested/);
		return true;
	});
});

test("cancelAbsence fails when NetSuite does not resolve the record page", async () => {
	const client = cancelClient({ resolved: "<html>Error</html>" });

	await assert.rejects(
		cancelAbsence(client, { id: "10" }),
		(error) => error instanceof NetsuiteError && /address of the page of absence 10/.test(error.message),
	);
	assert.deepStrictEqual(client.calls.pages, []);
});
