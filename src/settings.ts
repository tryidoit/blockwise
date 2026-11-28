import { App, Modal, Notice, PluginSettingTab, Setting, moment } from "obsidian";
import type BlockwisePlugin from "./main";
import { DeviceFlow, DriveFile } from "./backup/google";

class ConnectModal extends Modal {
	private cancelled = false;
	constructor(app: App, private flow: DeviceFlow, private onDone: (err?: Error) => void) {
		super(app);
	}
	onOpen() {
		this.titleEl.setText("Connect Google Drive");
		const { contentEl, flow } = this;
		contentEl.createEl("p", { text: "1. Open the Google page below and sign in.", cls: "setting-item-description" });
		new Setting(contentEl).addButton((b) =>
			b.setButtonText("Open google.com/device").setCta().onClick(() => window.open(flow.verificationUrl))
		);
		contentEl.createEl("p", { text: "2. Enter this code:", cls: "setting-item-description" });
		contentEl.createDiv({ text: flow.userCode, cls: "bw-code" });
		new Setting(contentEl).addButton((b) =>
			b.setButtonText("Copy code").onClick(() => void navigator.clipboard.writeText(flow.userCode).then(() => new Notice("Code copied")))
		);
		contentEl.createEl("p", { text: "Waiting for approval… this window closes automatically.", cls: "setting-item-description" });
	}
	onClose() {
		this.cancelled = true;
		this.contentEl.empty();
	}
	get isCancelled() {
		return this.cancelled;
	}
}

const fmtSize = (s?: string) => {
	const n = Number(s ?? 0);
	return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
};

export class BlockwiseSettingTab extends PluginSettingTab {
	private backups: DriveFile[] | null = null;
	private loadingBackups = false;

	constructor(app: App, private plugin: BlockwisePlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl: el } = this;
		el.empty();
		const d = this.plugin.data.settings;
		const b = d.backup;
		const save = () => void this.plugin.savePluginData();

		new Setting(el).setName("Editing").setHeading();
		new Setting(el)
			.setName("Slash menu")
			.setDesc("Type / at the start of a line (or after a space) to insert blocks, callouts, colors, variables and more.")
			.addToggle((t) => t.setValue(d.slashMenu).onChange((v) => { d.slashMenu = v; save(); }));

		new Setting(el).setName("Variables & lists").setHeading();
		new Setting(el)
			.setName("Click to edit")
			.setDesc("Click a rendered variable or list in a note to edit it. Variables use {{var:name}} and lists use {{list:name}}.")
			.addToggle((t) => t.setValue(d.clickToEdit).onChange((v) => { d.clickToEdit = v; save(); }));
		new Setting(el)
			.setName("Manage")
			.setDesc("Create, edit, rename and delete. Includes undo and redo.")
			.addButton((x) => x.setButtonText("Open").onClick(() => this.plugin.openManager()));

		new Setting(el).setName("Google Drive backup").setHeading();
		const help = el.createDiv({ cls: "setting-item-description bw-help" });
		help.createEl("p", { text: "Blockwise backs up to your own Google Drive using your own Google Cloud OAuth client, so no one else ever has access. Setup takes a few minutes and is explained in the README on GitHub." });
		help.createEl("p", { text: "Create an OAuth client of type “TVs and Limited Input devices”, enable the Google Drive API, and publish the consent screen (otherwise Google expires the sign-in after 7 days). Backups only touch files Blockwise created." });

		new Setting(el).setName("Client ID").addText((t) => t.setValue(b.clientId).setPlaceholder("xxxx.apps.googleusercontent.com").onChange((v) => { b.clientId = v.trim(); save(); }));
		new Setting(el).setName("Client secret").addText((t) => {
			t.inputEl.type = "password";
			t.setValue(b.clientSecret).onChange((v) => { b.clientSecret = v.trim(); save(); });
		});

		const drive = this.plugin.drive;
		const conn = new Setting(el).setName("Account");
		if (drive.connected) {
			conn.setDesc(`Connected${drive.account ? " as " + drive.account : ""} (this device).`);
			conn.addButton((x) => x.setButtonText("Disconnect").onClick(async () => { await drive.disconnect(); this.backups = null; this.display(); }));
		} else {
			conn.setDesc("Not connected. Each device connects separately.");
			conn.addButton((x) => x.setButtonText("Connect").setCta().onClick(() => void this.connect()));
		}

		if (!drive.connected) return;

		const st = this.plugin.backup.state;
		new Setting(el)
			.setName("Back up now")
			.setDesc(st.last ? `Last backup ${moment(st.last).format("MMM D, HH:mm")} on this device.${st.ok ? "" : " Last attempt failed: " + st.message}` : "No backup yet on this device.")
			.addButton((x) => x.setButtonText("Back up").setCta().onClick(async () => { await this.plugin.backup.run("manual", true); this.backups = null; this.display(); }));

		new Setting(el).setName("When to back up").setHeading();
		new Setting(el).setName("On a schedule").setDesc("Only runs if something changed since the last backup.")
			.addToggle((t) => t.setValue(b.intervalEnabled).onChange((v) => { b.intervalEnabled = v; save(); }))
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.addClass("bw-num");
				t.setValue(String(b.intervalMinutes)).onChange((v) => { b.intervalMinutes = Math.max(5, Number(v) || 60); save(); });
			}).addExtraButton((x) => x.setIcon("clock").setTooltip("Minutes between backups"));
		const trig = (name: string, desc: string, key: "onStartup" | "onCreate" | "onModify" | "onVariableChange") =>
			new Setting(el).setName(name).setDesc(desc).addToggle((t) => t.setValue(b[key]).onChange((v) => { b[key] = v; save(); }));
		trig("When Obsidian starts", "Shortly after opening the vault.", "onStartup");
		trig("When a note is created", "", "onCreate");
		trig("When a note is edited", "", "onModify");
		trig("When a variable or list changes", "", "onVariableChange");
		new Setting(el).setName("Wait after an event (minutes)").setDesc("Event triggers wait until things have been quiet this long, so a burst of edits makes one backup.")
			.addText((t) => { t.inputEl.type = "number"; t.inputEl.addClass("bw-num"); t.setValue(String(b.debounceMinutes)).onChange((v) => { b.debounceMinutes = Math.max(0, Number(v) || 0); save(); }); });
		new Setting(el).setName("Minimum time between backups (minutes)")
			.addText((t) => { t.inputEl.type = "number"; t.inputEl.addClass("bw-num"); t.setValue(String(b.minGapMinutes)).onChange((v) => { b.minGapMinutes = Math.max(1, Number(v) || 10); save(); }); });

		new Setting(el).setName("What to keep").setHeading();
		new Setting(el).setName("Backups to keep").setDesc("Older backups are deleted from Drive after each new one. Counted across all your devices.")
			.addText((t) => { t.inputEl.type = "number"; t.inputEl.addClass("bw-num"); t.setValue(String(b.keep)).onChange((v) => { b.keep = Math.max(1, Math.floor(Number(v) || 10)); save(); }); });
		new Setting(el).setName("Include settings folder").setDesc("Plugins, themes, hotkeys and Blockwise variables and lists.")
			.addToggle((t) => t.setValue(b.includeConfig).onChange((v) => { b.includeConfig = v; save(); }));
		new Setting(el).setName("Excluded folders").setDesc("One path per line.")
			.addTextArea((t) => t.setValue(b.excludeFolders).onChange((v) => { b.excludeFolders = v; save(); }));

		new Setting(el).setName("Backups on Drive").setHeading();
		const list = el.createDiv();
		if (this.backups) this.renderBackups(list);
		else {
			new Setting(list).setName("Show backups").setDesc("Lists backups, lets you save one into your vault to restore, or delete it.")
				.addButton((x) => x.setButtonText(this.loadingBackups ? "Loading…" : "Load").onClick(async () => {
					this.loadingBackups = true;
					try { this.backups = await this.plugin.backup.listBackups(); } catch (e) { new Notice(String(e instanceof Error ? e.message : e)); }
					this.loadingBackups = false;
					this.display();
				}));
		}
	}

	private renderBackups(host: HTMLElement) {
		if (!this.backups?.length) return void host.createEl("p", { text: "No backups yet.", cls: "setting-item-description" });
		for (const f of this.backups) {
			new Setting(host)
				.setName(moment(f.createdTime).format("MMM D, YYYY HH:mm"))
				.setDesc(`${f.name} · ${fmtSize(f.size)}`)
				.addButton((x) => x.setButtonText("Save to vault").onClick(async () => {
					try { new Notice(`Saved to ${await this.plugin.backup.downloadToVault(f)}. Unzip it to restore.`, 8000); }
					catch (e) { new Notice(String(e instanceof Error ? e.message : e)); }
				}))
				.addExtraButton((x) => x.setIcon("trash-2").setTooltip("Delete from Drive").onClick(async () => {
					try { await this.plugin.backup.deleteBackup(f); this.backups = this.backups!.filter((y) => y.id !== f.id); this.display(); }
					catch (e) { new Notice(String(e instanceof Error ? e.message : e)); }
				}));
		}
	}

	private async connect() {
		const b = this.plugin.data.settings.backup;
		if (!b.clientId || !b.clientSecret) return void new Notice("Enter your client ID and client secret first.");
		try {
			const flow = await this.plugin.drive.startDeviceFlow();
			const modal = new ConnectModal(this.app, flow, () => undefined);
			modal.open();
			try {
				await this.plugin.drive.pollDeviceFlow(flow, () => modal.isCancelled);
				modal.close();
				new Notice("Google Drive connected.");
			} catch (e) {
				modal.close();
				if (!(e instanceof Error && e.message === "Cancelled")) new Notice(e instanceof Error ? e.message : String(e), 8000);
			}
		} catch (e) {
			new Notice(e instanceof Error ? e.message : String(e), 8000);
		}
		this.display();
	}
}
