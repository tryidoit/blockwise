import { Editor, Menu, Plugin, TFile } from "obsidian";
import { BackupManager } from "./backup/manager";
import { GoogleDrive } from "./backup/google";
import { COLORS, TurnKind, applyColor, clearColor, insertAtCursor, toggleWrap, turnInto } from "./format";
import { ManagerModal, TokenPickerModal, editToken } from "./manager";
import { livePreviewExtension, processReading, refreshAll } from "./render";
import { BlockwiseSettingTab } from "./settings";
import { BlockPickerModal, SlashSuggest } from "./slash";
import { Kind, Store } from "./store";
import { TokenSuggest } from "./tokensuggest";
import { registerToc } from "./toc";
import { PluginData, mergeData } from "./types";

export default class BlockwisePlugin extends Plugin {
	data!: PluginData;
	store!: Store;
	drive!: GoogleDrive;
	backup!: BackupManager;
	private saveTimer: number | null = null;

	async onload() {
		this.data = mergeData(await this.loadData());
		this.store = new Store(this.app, this.data, () => void this.savePluginData());
		this.drive = new GoogleDrive(this.app, () => ({
			clientId: this.data.settings.backup.clientId,
			clientSecret: this.data.settings.backup.clientSecret,
		}));
		this.backup = new BackupManager(this);

		this.addSettingTab(new BlockwiseSettingTab(this.app, this));
		this.registerMarkdownPostProcessor((el) => processReading(this, el));
		this.registerEditorExtension(livePreviewExtension(this));
		this.registerEditorSuggest(new SlashSuggest(this));
		this.registerEditorSuggest(new TokenSuggest(this));
		registerToc(this);

		this.addRibbonIcon("braces", "Variables & lists", () => this.openManager());
		this.registerCommands();
		this.registerEditorMenu();

		this.register(
			this.store.subscribe(() => {
				refreshAll(this.app);
				this.backup.markDirty();
				if (this.data.settings.backup.onVariableChange) this.backup.request("variable change");
			})
		);

		this.app.workspace.onLayoutReady(() => {
			this.backup.start();
			const b = () => this.data.settings.backup;
			const isNote = (f: unknown): f is TFile => f instanceof TFile && f.extension === "md";
			this.registerEvent(this.app.vault.on("create", (f) => {
				this.backup.markDirty();
				if (b().onCreate && isNote(f)) this.backup.request("note created");
			}));
			this.registerEvent(this.app.vault.on("modify", (f) => {
				this.backup.markDirty();
				if (b().onModify && isNote(f)) this.backup.request("note edited");
			}));
			this.registerEvent(this.app.vault.on("delete", () => this.backup.markDirty()));
			this.registerEvent(this.app.vault.on("rename", () => this.backup.markDirty()));
		});
	}

	onunload() {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			void this.saveData(this.data);
		}
	}

	/** Debounced save so typing in settings doesn't hammer the disk. */
	savePluginData(): Promise<void> {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveData(this.data);
		}, 300);
		return Promise.resolve();
	}

	openManager(tab: Kind = "var") {
		new ManagerModal(this.app, this, tab).open();
	}

	editToken(kind: Kind, name: string) {
		editToken(this, kind, name);
	}

	private registerCommands() {
		this.addCommand({ id: "open-manager", name: "Open variables & lists", callback: () => this.openManager() });
		this.addCommand({ id: "insert-variable", name: "Insert variable", editorCallback: (e) => new TokenPickerModal(this, e, "var").open() });
		this.addCommand({ id: "insert-list", name: "Insert list", editorCallback: (e) => new TokenPickerModal(this, e, "list").open() });
		this.addCommand({ id: "undo-vars", name: "Undo variable/list change", callback: () => void this.store.undo() });
		this.addCommand({ id: "redo-vars", name: "Redo variable/list change", callback: () => void this.store.redo() });
		this.addCommand({ id: "editor-undo", name: "Undo typing", editorCallback: (e) => e.undo() });
		this.addCommand({ id: "editor-redo", name: "Redo typing", editorCallback: (e) => e.redo() });

		this.addCommand({
			id: "insert-block", name: "Insert block…",
			editorCallback: (e) => new BlockPickerModal(this, e, () => true, "Insert a block…").open(),
		});
		this.addCommand({
			id: "turn-into", name: "Turn into…",
			editorCallback: (e) => new BlockPickerModal(this, e, (b) => !!b.turn, "Turn this line into…").open(),
		});
		this.addCommand({
			id: "text-color", name: "Text color / highlight…",
			editorCallback: (e) =>
				new BlockPickerModal(this, e, (b) => b.id.startsWith("color-") || b.id.startsWith("bg-"), "Pick a color…").open(),
		});
		this.addCommand({ id: "clear-color", name: "Clear text color", editorCallback: (e) => clearColor(e) });

		const turns: [TurnKind, string][] = [
			["text", "Text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"],
			["bullet", "Bulleted list"], ["numbered", "Numbered list"], ["todo", "To-do list"], ["quote", "Quote"],
		];
		for (const [kind, label] of turns) {
			this.addCommand({ id: `turn-${kind}`, name: `Turn into ${label}`, editorCallback: (e) => turnInto(e, kind) });
		}
		const wraps: [string, string, string, string?][] = [
			["bold", "Bold", "**"], ["italic", "Italic", "*"], ["strike", "Strikethrough", "~~"],
			["highlight", "Highlight", "=="], ["inline-code", "Inline code", "`"],
		];
		for (const [id, label, open, close] of wraps) {
			this.addCommand({ id: `fmt-${id}`, name: `Toggle ${label.toLowerCase()}`, editorCallback: (e) => toggleWrap(e, open, close ?? open) });
		}
		for (const c of COLORS) {
			this.addCommand({ id: `color-${c}`, name: `Color: ${c} text`, editorCallback: (e) => applyColor(e, c, false) });
			this.addCommand({ id: `bg-${c}`, name: `Color: ${c} highlight`, editorCallback: (e) => applyColor(e, c, true) });
		}
		this.addCommand({
			id: "insert-toc", name: "Insert table of contents",
			editorCallback: (e: Editor) => insertAtCursor(e, "```bw-toc\n```\n"),
		});
		this.addCommand({ id: "backup-now", name: "Back up to Google Drive now", callback: () => void this.backup.run("manual", true) });
	}

	private registerEditorMenu() {
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
				menu.addItem((i) => i.setTitle("Blockwise: turn into…").setIcon("replace")
					.onClick(() => new BlockPickerModal(this, editor, (b) => !!b.turn, "Turn this line into…").open()));
				menu.addItem((i) => i.setTitle("Blockwise: color…").setIcon("palette")
					.onClick(() => new BlockPickerModal(this, editor, (b) => b.id.startsWith("color-") || b.id.startsWith("bg-"), "Pick a color…").open()));
				menu.addItem((i) => i.setTitle("Blockwise: insert variable or list…").setIcon("braces")
					.onClick(() => new TokenPickerModal(this, editor).open()));
			})
		);
	}
}
