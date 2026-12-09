import { differenceInCalendarDays } from "date-fns/differenceInCalendarDays";
import { format } from "date-fns/format";
import { isValid } from "date-fns/isValid";
import { parse } from "date-fns/parse";
import { parseISO } from "date-fns/parseISO";
import { currentEmployeeId } from "./absences.mjs";
import { NetsuiteError, UsageError } from "./errors.mjs";

export const RESOLVE_PATH = "/app/common/scripting/nlapijsonhandler.nl";
const BACKEND_PATH = "/app/site/hosting/scriptlet.nl?";
const BACKEND_SCRIPT = "customscript_ct_hr_sl__back_runner__lv_r";
const BACKEND_DEPLOYMENT = "customdeploy_ct_hr_sl__back_runner__lv_r";
// The job is a fixed name. It must never be built from a flag or from any other input.
export const BALANCE_JOB = "ct.hr.leaveReport.fetchEmployeeBalance";

const ISO = "yyyy-MM-dd";
const ISO_ANSWER_PATTERN = "yyyy-M-d";
const KINDS = { 2: "annual", 3: "advanced" };
const ANNUAL_NAME = "Annual Leave";
const FIGURES = {
	entitlement: "totalEntitlement",
	broughtForward: "broughtForward",
	taken: "taken",
	booked: "booked",
	available: "totalAvailable",
	availableToDate: "availableToDate",
	entitlementToDate: "entitlementToDate",
};
const DATE_TOKENS = new Set(["d", "dd", "M", "MM", "MMM", "MMMM"]);

const unavailable = () =>
	new NetsuiteError("The Leave Report is not available on this account (is the CloudTamers bundle installed?)", {
		status: 500,
	});

const post = async (client, path, fields, what) => {
	let text;
	try {
		text = await client.form(path, fields);
	} catch (error) {
		if (error instanceof NetsuiteError && error.status === 500) throw unavailable();
		throw error;
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new NetsuiteError(`The Leave Report ${what} answered with something that is not JSON.`, {
			detail: String(text).trim().split("\n")[0].slice(0, 200) || null,
		});
	}
};

export const resolveReportUrl = async (client) => {
	const answer = await post(
		client,
		RESOLVE_PATH,
		{
			jrid: "1",
			jrmethod: "remoteObject.resolveURL",
			jrparams: JSON.stringify(["SUITELET", BACKEND_SCRIPT, BACKEND_DEPLOYMENT, null]),
		},
		"address lookup",
	);
	const path = answer?.result;
	if (typeof path === "string" && path.startsWith(BACKEND_PATH)) return path;
	throw unavailable();
};

export const requestBalance = (client, { url, employeeId, requestDate }) =>
	post(
		client,
		url,
		{
			token: `BGR_${Date.now()}`,
			passback: "{}",
			instructions: JSON.stringify({
				sFunction: BALANCE_JOB,
				aParams: [{ employeeId, requestDate, showExpiredAdjustments: false }],
			}),
		},
		"backend",
	);

// NetSuite names the date format of the user as d/M/yy, dd.MM.yy and the like, with a four digit year.
export const datePatternOf = (netsuitePattern) => {
	const parts = String(netsuitePattern).match(/([A-Za-z])\1*|[^A-Za-z]+/g) ?? [];
	const tokens = parts.map((part) => {
		if (/^y+$/.test(part)) return "yyyy";
		if (DATE_TOKENS.has(part) || /^[^A-Za-z']+$/.test(part)) return part;
		throw new NetsuiteError(`The Leave Report wants its dates as "${netsuitePattern}", which the CLI cannot write.`);
	});
	return tokens.join("");
};

const isoOf = (value, pattern, what) => {
	if (value === undefined || value === null || value === "") return null;
	const date = parse(String(value), pattern, new Date(2000, 0, 1));
	if (isValid(date)) return format(date, ISO);
	throw new NetsuiteError(`The Leave Report returned "${value}" as the ${what}, which is not a date as ${pattern}.`);
};

const figureOf = (calculation, field, pot) => {
	const value = calculation[field];
	const amount = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	if (typeof amount === "number" && Number.isFinite(amount)) return amount;
	throw new NetsuiteError(`The Leave Report returned no number as "${field}" of ${pot}.`);
};

const toPot = (calculation, pattern) => {
	const kind = KINDS[calculation?.leaveSourceType];
	if (kind === undefined) {
		throw new NetsuiteError(
			`The Leave Report returned a pot of an unknown kind (leaveSourceType ${calculation?.leaveSourceType}).`,
		);
	}
	const source = calculation.source ?? {};
	const name = kind === "annual" ? ANNUAL_NAME : source.advanceTemplateName;
	if (typeof name !== "string" || name === "") {
		throw new NetsuiteError('The Leave Report returned a pot without a name ("source.advanceTemplateName").');
	}
	// A pot of a template runs in cycles. Only its description, "<name>: <start> - <end>", holds the
	// cycle of the report date; the dates of its source are those of the template.
	const [start, end] =
		kind === "annual"
			? [source.periodStart, source.periodEnd]
			: (/: (.+?) - (.+)$/.exec(String(calculation.description ?? ""))?.slice(1) ?? []);
	return {
		name,
		kind,
		periodStart: isoOf(start, pattern, `start of ${name}`),
		periodEnd: isoOf(end, pattern, `end of ${name}`),
		unit: calculation.isHours === true ? "hours" : "days",
		...Object.fromEntries(Object.entries(FIGURES).map(([key, field]) => [key, figureOf(calculation, field, name)])),
	};
};

const assertReportDate = (calculations, date) => {
	const requested = parseISO(date);
	for (const calculation of calculations) {
		const echo = calculation?.calculationContext?.requestDate;
		if (echo === undefined || echo === null) continue;
		const answered = parseISO(String(echo).slice(0, 10));
		if (isValid(answered) && Math.abs(differenceInCalendarDays(answered, requested)) <= 1) continue;
		throw new NetsuiteError(`The Leave Report answered for ${echo}, not for ${date}, so its figures are not shown.`);
	}
};

export const toReport = (funcResponse, { date, pattern }) => {
	const calculations = funcResponse?.rawData?.calculations;
	if (!Array.isArray(calculations)) {
		throw new NetsuiteError('The Leave Report returned no pots ("funcResponse.rawData.calculations" is missing).');
	}
	assertReportDate(calculations, date);
	const pots = calculations.map((calculation) => toPot(calculation, pattern));
	return [...pots.filter((pot) => pot.kind === "annual"), ...pots.filter((pot) => pot.kind !== "annual")];
};

export const fetchLeaveReport = async (client, { date }) => {
	if (!isValid(parseISO(date))) throw new UsageError(`${date} is not a date of the calendar.`);
	const [url, employeeId] = await Promise.all([resolveReportUrl(client), currentEmployeeId(client)]);

	// The backend takes the date in the date format of the user, which the CLI does not know. An ISO
	// date is refused with a message that names the format, so nothing is guessed.
	let pattern = ISO_ANSWER_PATTERN;
	let answer = await requestBalance(client, { url, employeeId, requestDate: date });
	const wanted = answer?.error === true ? /\(must match (.+)\)/.exec(String(answer.errMessage))?.[1] : undefined;
	if (wanted !== undefined) {
		pattern = datePatternOf(wanted);
		answer = await requestBalance(client, { url, employeeId, requestDate: format(parseISO(date), pattern) });
	}
	if (answer?.error !== false) {
		throw new NetsuiteError("The Leave Report refused the request.", {
			detail: answer?.errMessage ? String(answer.errMessage) : null,
		});
	}
	return { date, pots: toReport(answer.funcResponse, { date, pattern }) };
};
