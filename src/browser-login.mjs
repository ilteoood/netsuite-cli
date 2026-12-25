import { mkdir } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import puppeteer from "puppeteer";
import { BROWSER_PROFILE_DIRECTORY, LOGIN_COOKIE_PATH } from "./cache.mjs";
import { UsageError } from "./errors.mjs";
import { rememberLoginCookies, restoreLoginCookies } from "./login-cookies.mjs";

const LOGIN_TIMEOUT_MS = 600_000;
const HEADLESS_LOGIN_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 2000;

const DISABLED_FEATURES = [
	"EnableBoundSessionCredentials",
	"EnableBoundSessionCredentialsContinuity",
	"DeviceBoundSessions",
	"DeviceBoundSessionCredentialsMac",
	"DeviceBoundSessionsForSingleSignOn",
];

const sessionRank = (cookie, host) => {
	const onAccountHost = cookie.domain === host || cookie.domain === `.${host}`;
	if (onAccountHost && cookie.path === "/") return 0;
	if (onAccountHost) return 1;
	if (cookie.domain === ".netsuite.com" && cookie.path === "/") return 2;
	return Number.POSITIVE_INFINITY;
};

export const pickSessionCookieCandidates = (cookies, account) => {
	const host = `${account}.app.netsuite.com`;
	return cookies
		.filter((cookie) => cookie.name === "JSESSIONID" && Number.isFinite(sessionRank(cookie, host)))
		.sort((left, right) => sessionRank(left, host) - sessionRank(right, host))
		.map((cookie) => cookie.value)
		.filter((value, index, values) => values.indexOf(value) === index);
};

export const isAccountHost = (pageUrl, account) => {
	try {
		return new URL(pageUrl).host === `${account}.app.netsuite.com`;
	} catch {
		return false;
	}
};

export const accountFromHost = (pageUrl) => {
	try {
		return /^(\d+)\.app\.netsuite\.com$/.exec(new URL(pageUrl).host)?.[1] ?? null;
	} catch {
		return null;
	}
};

const readSessionCookies = async (browser) => {
	try {
		return await browser.cookies();
	} catch (error) {
		throw new UsageError(
			`The browser closed before the NetSuite session appeared (${error.message}). Run the command again and leave it running until the sign-in completes.`,
		);
	}
};

export const loginForSessionCookie = async (options = {}) => {
	if (!options.account && !options.loginUrl) {
		throw new UsageError(
			'Signing in needs the NetSuite sign-in page when no account is set, because the account is only known once the browser lands on it. Run "netsuite-cli login <url>" once to store it.',
		);
	}
	const profileDirectory = options.profileDirectory ?? BROWSER_PROFILE_DIRECTORY;
	const loginCookiesPath = options.loginCookiesPath ?? LOGIN_COOKIE_PATH;
	await mkdir(profileDirectory, { recursive: true });
	const headless = options.headless !== false;
	const timeoutMs = options.timeoutMs ?? (headless ? HEADLESS_LOGIN_TIMEOUT_MS : LOGIN_TIMEOUT_MS);
	const validate = options.validate ?? (() => true);
	const loginUrl =
		options.loginUrl ?? `https://${options.account}.app.netsuite.com/app/accounting/transactions/weeklytimelist.nl`;

	let browser;
	try {
		browser = await puppeteer.launch({
			userDataDir: profileDirectory,
			headless,
			args: [
				"--no-first-run",
				"--no-default-browser-check",
				"--disable-dev-shm-usage",
				"--password-store=basic",
				`--disable-features=${DISABLED_FEATURES.join(",")}`,
			],
		});
	} catch (error) {
		throw new UsageError(
			/root|sandbox/i.test(error.message)
				? `The browser could not be started (${error.message}). Set PUPPETEER_DANGEROUS_NO_SANDBOX=true to start Chrome without its sandbox.`
				: `The browser could not be started (${error.message}). Close every Chrome that uses the login profile and run the command again.`,
		);
	}

	try {
		const page = await browser.newPage();
		await restoreLoginCookies(browser, { path: loginCookiesPath });
		await page.goto(loginUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const account = options.account ?? accountFromHost(page.url());
			if (account && isAccountHost(page.url(), account)) {
				const cookies = await readSessionCookies(browser);
				for (const candidate of pickSessionCookieCandidates(cookies, account)) {
					if (await validate(`JSESSIONID=${candidate}`, account)) {
						rememberLoginCookies(cookies, { path: loginCookiesPath });
						return { cookieHeader: `JSESSIONID=${candidate}`, account };
					}
				}
			}
			await setTimeout(POLL_INTERVAL_MS);
		}
		throw new UsageError(
			'No signed-in NetSuite session was captured. Run "netsuite-cli login" to sign in with a browser window, then run the command again.',
		);
	} finally {
		await browser.close();
	}
};
