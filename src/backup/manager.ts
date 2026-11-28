import { Notice, Platform, moment, normalizePath } from "obsidian";
import { Zippable, zip, zipSync } from "fflate";
import type BlockwisePlugin from "../main";
import { DriveFile } from "./google";

const STATE_KEY = "blockwise-backup-state";
const SKIP_CONFIG = ["workspace.json", "workspace-mobile.json", "cache"];
const STORED_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "zip", "7z", "gz", "mp3", "m4a", "mp4", "mov", "mkv", "webm", "pdf", "docx", "xlsx", "pptx", "woff", "woff2"]);

interface BackupState {
	last: number;
	lastAttempt: number;
	ok: boolean;
	message: string;
}

export class BackupManager {
	private running = false;
	private dirty = true;
	private pending: { reason: string; at: number } | null = null;
	private statusEl: HTMLElement | null = null;

	constructor(private plugin: BlockwisePlugin) {}

	private get s() {
		return this.plugin.data.settings.backup;
	}
	get state(): BackupState {
		return (this.plugin.app.loadLocalStorage(STATE_KEY) as BackupState | null) ?? { last: 0, lastAttempt: 0, ok: true, message: "" };
	}
	private setState(p: Partial<BackupState>) {
		this.plugin.app.saveLocalStorage(STATE_KEY, { ...this.state, ...p });
		this.paintStatus();
	}
	get isRunning() {
		return this.running;
	}
	private get ready() {
		return this.plugin.drive.connected;
	}

	start() {
		this.statusEl = this.plugin.addStatusBarItem();
		this.statusEl.addClass("bw-status");
		this.paintStatus();
		this.plugin.registerInterval(window.setInterval(() => void this.tick(), 60_000));
		this.plugin.registerDomEvent(document, "visibilitychange", () => {
			if (document.visibilityState === "visible") void this.tick();
		});
		if (this.s.onStartup) window.setTimeout(() => this.request("startup", true), 20_000);
	}

	markDirty() {
		this.dirty = true;
	}

	/** Called by event hooks. Backups wait for the debounce period after the last event. */
	request(reason: string, immediate = false) {
		if (!this.ready) return;
		this.dirty = true;
		this.pending = { reason, at: immediate ? 0 : Date.now() };
		if (immediate) void this.tick();
	}

	private async tick() {
		if (!this.ready || this.running) return;
		const now = Date.now();
		const st = this.state;
		const gap = Math.max(1, this.s.minGapMinutes) * 60_000;
		if (now - Math.max(st.last, st.lastAttempt) < gap) return;
		if (this.pending && now - this.pending.at >= this.s.debounceMinutes * 60_000) {
			await this.run(this.pending.reason);
		} else if (this.s.intervalEnabled && this.dirty && now - st.last >= Math.max(5, this.s.intervalMinutes) * 60_000) {
			await this.run("schedule");
		}
	}

	private paintStatus() {
		if (!this.statusEl) return;
		const st = this.state;
		if (!this.plugin.drive.connected) return this.statusEl.setText("");
		const text = this.running
			? "Backing up…"
			: !st.ok
				? "Backup failed"
				: st.last
					? `Backed up ${moment(st.last).fromNow()}`
					: "No backup yet";
		this.statusEl.setText(text);
		this.statusEl.setAttr("aria-label", st.ok ? "Blockwise Google Drive backup" : st.message);
	}

	private async collect(): Promise<Zippable> {
		const { vault } = this.plugin.app;
		const excludes = this.s.excludeFolders.split("\n").map((x) => x.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean);
		excludes.push("Blockwise restores");
		const skipped = (p: string) => excludes.some((e) => p === e || p.startsWith(e + "/"));
		const files: Zippable = {};
		const put = (path: string, buf: ArrayBuffer, mtime: number) => {
			const ext = path.split(".").pop()?.toLowerCase() ?? "";
			files[path] = [new Uint8Array(buf), { level: STORED_EXT.has(ext) ? 0 : 6, mtime }];
		};
		for (const f of vault.getFiles()) {
			if (skipped(f.path)) continue;
			put(f.path, await vault.readBinary(f), f.stat.mtime);
		}
		if (this.s.includeConfig) {
			const adapter = vault.adapter;
			const walk = async (dir: string) => {
				const listing = await adapter.list(dir);
				for (const p of listing.files) {
					const base = p.split("/").pop() ?? "";
					if (SKIP_CONFIG.includes(base) || skipped(p)) continue;
					const stat = await adapter.stat(p);
					put(p, await adapter.readBinary(p), stat?.mtime ?? Date.now());
				}
				for (const d of listing.folders) {
					const base = d.split("/").pop() ?? "";
					if (SKIP_CONFIG.includes(base) || skipped(d)) continue;
					await walk(d);
				}
			};
			try { await walk(vault.configDir); } catch { /* config folder unreadable: skip */ }
		}
		return files;
	}

	private zipFiles(files: Zippable): Promise<Uint8Array> {
		return new Promise((resolve) => {
			try {
				zip(files, { level: 6 }, (err, data) => resolve(err ? zipSync(files) : data));
			} catch {
				resolve(zipSync(files));
			}
		});
	}

	private folderName() {
		return `Obsidian backups - ${this.plugin.app.vault.getName()}`;
	}

	private deviceTag() {
		return Platform.isIosApp ? "ios" : Platform.isAndroidApp ? "android" : Platform.isMacOS ? "mac" : "desktop";
	}

	async run(reason: string, manual = false): Promise<boolean> {
		if (this.running) {
			if (manual) new Notice("A backup is already running.");
			return false;
		}
		if (!this.ready) {
			if (manual) new Notice("Connect Google Drive in Blockwise settings first.");
			return false;
		}
		this.running = true;
		this.setState({ lastAttempt: Date.now() });
		try {
			if (manual) new Notice("Backing up to Google Drive…");
			const files = await this.collect();
			const data = await this.zipFiles(files);
			const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
			const drive = this.plugin.drive;
			const folder = await drive.ensureFolder(this.folderName());
			const vaultName = this.plugin.app.vault.getName().replace(/[^\w.-]+/g, "_");
			const name = `${vaultName}_${moment().format("YYYY-MM-DD_HHmmss")}_${this.deviceTag()}.zip`;
			await drive.upload(folder, name, buf);
			await this.prune(folder);
			this.pending = null;
			this.dirty = false;
			this.setState({ last: Date.now(), ok: true, message: "" });
			if (manual) new Notice(`Backup complete (${reason}).`);
			return true;
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			this.setState({ ok: false, message });
			if (manual) new Notice(`Backup failed: ${message}`, 8000);
			else console.error("Blockwise backup failed", e);
			return false;
		} finally {
			this.running = false;
			this.paintStatus();
		}
	}

	private async prune(folderId: string) {
		const keep = Math.max(1, Math.floor(this.s.keep));
		const all = (await this.plugin.drive.list(folderId)).filter((f) => f.name.endsWith(".zip"));
		for (const old of all.slice(keep)) await this.plugin.drive.remove(old.id);
	}

	async listBackups(): Promise<DriveFile[]> {
		const folder = await this.plugin.drive.ensureFolder(this.folderName());
		return this.plugin.drive.list(folder);
	}

	async deleteBackup(f: DriveFile) {
		await this.plugin.drive.remove(f.id);
	}

	/** Saves a backup zip into the vault so it can be unzipped/restored. */
	async downloadToVault(f: DriveFile): Promise<string> {
		const { vault } = this.plugin.app;
		const dir = "Blockwise restores";
		if (!(await vault.adapter.exists(dir))) await vault.adapter.mkdir(dir);
		const path = normalizePath(`${dir}/${f.name}`);
		const buf = await this.plugin.drive.download(f.id);
		if (await vault.adapter.exists(path)) await vault.adapter.writeBinary(path, buf);
		else await vault.createBinary(path, buf);
		return path;
	}
}
