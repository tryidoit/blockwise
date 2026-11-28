import { App, RequestUrlParam, RequestUrlResponse, requestUrl } from "obsidian";

const DEVICE_URL = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
// drive.file only lets the plugin see files it created itself.
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN_KEY = "blockwise-google-tokens";

interface Tokens {
	access: string;
	refresh: string;
	expires: number;
	email?: string;
}

export interface DeviceFlow {
	deviceCode: string;
	userCode: string;
	verificationUrl: string;
	interval: number;
	expiresAt: number;
}

export interface DriveFile {
	id: string;
	name: string;
	size?: string;
	createdTime: string;
}

export interface Creds {
	clientId: string;
	clientSecret: string;
}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = "application/x-www-form-urlencoded";

export class GoogleDrive {
	constructor(private app: App, private creds: () => Creds) {}

	// Tokens live in device-local storage: they are never written into the vault,
	// never synced, and never included in backups.
	private get tokens(): Tokens | null {
		return (this.app.loadLocalStorage(TOKEN_KEY) as Tokens | null) ?? null;
	}
	private set tokens(t: Tokens | null) {
		this.app.saveLocalStorage(TOKEN_KEY, t);
	}

	get connected() {
		return !!this.tokens?.refresh;
	}
	get account() {
		return this.tokens?.email;
	}

	async startDeviceFlow(): Promise<DeviceFlow> {
		const { clientId } = this.creds();
		if (!clientId) throw new Error("Enter your Google client ID first.");
		const res = await requestUrl({
			url: DEVICE_URL, method: "POST", contentType: FORM, throw: false,
			body: form({ client_id: clientId, scope: SCOPE }),
		});
		if (res.status !== 200) throw new Error(this.describe(res, "Couldn't start sign-in"));
		const j = res.json;
		return {
			deviceCode: j.device_code,
			userCode: j.user_code,
			verificationUrl: j.verification_url ?? j.verification_uri ?? "https://www.google.com/device",
			interval: Math.max(3, j.interval ?? 5),
			expiresAt: Date.now() + (j.expires_in ?? 900) * 1000,
		};
	}

	/** Resolves when the user approves; throws on denial/expiry/cancel. */
	async pollDeviceFlow(flow: DeviceFlow, cancelled: () => boolean): Promise<void> {
		const { clientId, clientSecret } = this.creds();
		let interval = flow.interval;
		while (Date.now() < flow.expiresAt) {
			await sleep(interval * 1000);
			if (cancelled()) throw new Error("Cancelled");
			const res = await requestUrl({
				url: TOKEN_URL, method: "POST", contentType: FORM, throw: false,
				body: form({
					client_id: clientId, client_secret: clientSecret, device_code: flow.deviceCode,
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				}),
			});
			const j = res.json ?? {};
			if (res.status === 200 && j.access_token) {
				this.tokens = {
					access: j.access_token,
					refresh: j.refresh_token,
					expires: Date.now() + (j.expires_in ?? 3600) * 1000 - 60000,
				};
				await this.loadEmail();
				return;
			}
			if (j.error === "authorization_pending") continue;
			if (j.error === "slow_down") { interval += 5; continue; }
			if (j.error === "access_denied") throw new Error("Access was denied.");
			if (j.error === "expired_token") break;
			throw new Error(this.describe(res, "Sign-in failed"));
		}
		throw new Error("The code expired. Try connecting again.");
	}

	private async loadEmail() {
		try {
			const res = await this.api({ url: `${DRIVE}/about?fields=user(emailAddress)`, method: "GET" });
			const email = res.json?.user?.emailAddress;
			const t = this.tokens;
			if (email && t) this.tokens = { ...t, email };
		} catch { /* optional */ }
	}

	async disconnect() {
		const t = this.tokens;
		this.tokens = null;
		if (t?.refresh) {
			try { await requestUrl({ url: `${REVOKE_URL}?token=${encodeURIComponent(t.refresh)}`, method: "POST", throw: false }); } catch { /* ignore */ }
		}
	}

	private async accessToken(force = false): Promise<string> {
		const t = this.tokens;
		if (!t) throw new Error("Not connected to Google Drive.");
		if (!force && Date.now() < t.expires) return t.access;
		const { clientId, clientSecret } = this.creds();
		const res = await requestUrl({
			url: TOKEN_URL, method: "POST", contentType: FORM, throw: false,
			body: form({ client_id: clientId, client_secret: clientSecret, refresh_token: t.refresh, grant_type: "refresh_token" }),
		});
		if (res.status !== 200 || !res.json?.access_token) {
			if (res.json?.error === "invalid_grant") {
				this.tokens = null;
				throw new Error("Google sign-in expired. Reconnect in Blockwise settings.");
			}
			throw new Error(this.describe(res, "Couldn't refresh Google sign-in"));
		}
		this.tokens = { ...t, access: res.json.access_token, expires: Date.now() + (res.json.expires_in ?? 3600) * 1000 - 60000 };
		return res.json.access_token;
	}

	private describe(res: RequestUrlResponse, prefix: string): string {
		const j = res.json;
		const msg = j?.error_description ?? j?.error?.message ?? (typeof j?.error === "string" ? j.error : "") ?? "";
		return `${prefix} (${res.status}${msg ? ": " + msg : ""}).`;
	}

	async api(req: RequestUrlParam): Promise<RequestUrlResponse> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const token = await this.accessToken(attempt > 0);
			const res = await requestUrl({ ...req, throw: false, headers: { ...(req.headers ?? {}), Authorization: `Bearer ${token}` } });
			if (res.status === 401 && attempt === 0) continue;
			if (res.status >= 400) throw new Error(this.describe(res, "Google Drive error"));
			return res;
		}
		throw new Error("Google Drive rejected the sign-in.");
	}

	async ensureFolder(name: string): Promise<string> {
		const q = `name='${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
		const found = await this.api({ url: `${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`, method: "GET" });
		if (found.json.files?.length) return found.json.files[0].id;
		const made = await this.api({
			url: `${DRIVE}/files?fields=id`, method: "POST", contentType: "application/json",
			body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
		});
		return made.json.id;
	}

	async upload(folderId: string, name: string, data: ArrayBuffer): Promise<void> {
		const init = await this.api({
			url: `${UPLOAD}?uploadType=resumable`, method: "POST", contentType: "application/json; charset=UTF-8",
			headers: { "X-Upload-Content-Type": "application/zip" },
			body: JSON.stringify({ name, parents: [folderId], mimeType: "application/zip" }),
		});
		const hdr = Object.entries(init.headers).find(([k]) => k.toLowerCase() === "location");
		if (!hdr) throw new Error("Google Drive didn't return an upload location.");
		const token = await this.accessToken();
		const put = await requestUrl({
			url: hdr[1], method: "PUT", contentType: "application/zip", body: data, throw: false,
			headers: { Authorization: `Bearer ${token}` },
		});
		if (put.status >= 400) throw new Error(this.describe(put, "Upload failed"));
	}

	async list(folderId: string): Promise<DriveFile[]> {
		const out: DriveFile[] = [];
		let pageToken = "";
		do {
			const q = `'${folderId}' in parents and trashed=false`;
			const url = `${DRIVE}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,size,createdTime)&orderBy=createdTime desc&pageSize=100${pageToken ? "&pageToken=" + pageToken : ""}`;
			const res = await this.api({ url, method: "GET" });
			out.push(...(res.json.files ?? []));
			pageToken = res.json.nextPageToken ?? "";
		} while (pageToken);
		return out;
	}

	async remove(id: string) {
		await this.api({ url: `${DRIVE}/files/${id}`, method: "DELETE" });
	}

	async download(id: string): Promise<ArrayBuffer> {
		const res = await this.api({ url: `${DRIVE}/files/${id}?alt=media`, method: "GET" });
		return res.arrayBuffer;
	}
}
