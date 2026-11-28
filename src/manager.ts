import { App, Editor, FuzzySuggestModal, Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import type BlockwisePlugin from "./main";
import { Kind } from "./store";
import { ListFormat } from "./types";

const FORMAT_LABELS: Record<ListFormat, string> = {
	bullet: "Bulleted",
	numbered: "Numbered",
	todo: "To-do",
	inline: "Inline (comma separated)",
};

export class PromptModal extends Modal {
	constructor(
		app: App,
		private title: string,
		private initial: string,
		private onSubmit: (value: string) => void,
		private opts: { placeholder?: string; multiline?: boolean; cta?: string } = {}
	) {
		super(app);
	}
	onOpen() {
		this.titleEl.setText(this.title);
		const input = this.opts.multiline
			? this.contentEl.createEl("textarea", { cls: "bw-prompt-input", attr: { rows: "6" } })
			: this.contentEl.createEl("input", { cls: "bw-prompt-input", type: "text" });
		input.value = this.initial;
		if (this.opts.placeholder) input.placeholder = this.opts.placeholder;
		const submit = () => {
			const v = input.value;
			this.close();
			this.onSubmit(v);
		};
		if (!this.opts.multiline) {
			input.addEventListener("keydown", (e) => {
				if ((e as KeyboardEvent).key === "Enter") {
					e.preventDefault();
					submit();
				}
			});
		}
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText(this.opts.cta ?? "Save").setCta().onClick(submit));
		window.setTimeout(() => (input.focus(), input.select()), 30);
	}
	onClose() {
		this.contentEl.empty();
	}
}

class UsagesModal extends Modal {
	constructor(app: App, private label: string, private files: TFile[]) {
		super(app);
	}
	onOpen() {
		this.titleEl.setText(`Notes using ${this.label}`);
		if (!this.files.length) this.contentEl.createEl("p", { text: "Not used in any note yet.", cls: "setting-item-description" });
		for (const f of this.files) {
			const row = this.contentEl.createDiv({ cls: "bw-usage-row" });
			const a = row.createEl("a", { text: f.path });
			a.addEventListener("click", (e) => {
				e.preventDefault();
				this.close();
				void this.app.workspace.getLeaf(false).openFile(f);
			});
		}
	}
	onClose() {
		this.contentEl.empty();
	}
}

async function showUsages(plugin: BlockwisePlugin, kind: Kind, name: string) {
	const files = await plugin.store.findUsages(kind, name);
	new UsagesModal(plugin.app, `{{${kind}:${name}}}`, files).open();
}

export function insertToken(editor: Editor, kind: Kind, name: string) {
	editor.replaceSelection(`{{${kind}:${name}}}`);
}

/** Edit a variable's value directly, or open the list editor. */
export function editToken(plugin: BlockwisePlugin, kind: Kind, name: string) {
	if (kind === "list") {
		new ManagerModal(plugin.app, plugin, "list", name).open();
		return;
	}
	if (!(name in plugin.store.variables)) {
		new PromptModal(plugin.app, `Create variable "${name}"`, "", (v) => plugin.store.createVar(name, v), { cta: "Create" }).open();
		return;
	}
	new PromptModal(plugin.app, `Edit "${name}"`, plugin.store.variables[name], (v) => plugin.store.setVar(name, v), {
		multiline: false,
	}).open();
}

interface PickItem {
	kind: Kind | "new-var" | "new-list";
	name: string;
	label: string;
}

export class TokenPickerModal extends FuzzySuggestModal<PickItem> {
	constructor(private plugin: BlockwisePlugin, private editor: Editor, private only?: Kind) {
		super(plugin.app);
		this.setPlaceholder(only === "list" ? "Insert a list…" : only === "var" ? "Insert a variable…" : "Insert a variable or list…");
	}
	getItems(): PickItem[] {
		const s = this.plugin.store;
		const items: PickItem[] = [];
		if (this.only !== "list") for (const n of Object.keys(s.variables).sort()) items.push({ kind: "var", name: n, label: `Variable: ${n}` });
		if (this.only !== "var") for (const n of Object.keys(s.lists).sort()) items.push({ kind: "list", name: n, label: `List: ${n}` });
		if (this.only !== "list") items.push({ kind: "new-var", name: "", label: "+ New variable…" });
		if (this.only !== "var") items.push({ kind: "new-list", name: "", label: "+ New list…" });
		return items;
	}
	getItemText(i: PickItem) {
		return i.label;
	}
	onChooseItem(i: PickItem) {
		const { editor, plugin } = this;
		if (i.kind === "var" || i.kind === "list") return insertToken(editor, i.kind, i.name);
		const kind: Kind = i.kind === "new-var" ? "var" : "list";
		new PromptModal(plugin.app, kind === "var" ? "New variable name" : "New list name", "", (name) => {
			const ok = kind === "var" ? plugin.store.createVar(name) : plugin.store.createList(name);
			if (!ok) return;
			insertToken(editor, kind, name.trim());
			if (kind === "var") editToken(plugin, "var", name.trim());
			else editToken(plugin, "list", name.trim());
		}, { cta: "Create" }).open();
	}
}

export class ManagerModal extends Modal {
	private barEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private unsub?: () => void;
	private filter = "";
	private openLists = new Set<string>();

	constructor(app: App, private plugin: BlockwisePlugin, private tab: Kind = "var", focusList?: string) {
		super(app);
		if (focusList) this.openLists.add(focusList);
		this.focusList = focusList;
	}
	private focusList?: string;

	onOpen() {
		this.modalEl.addClass("bw-manager");
		this.titleEl.setText("Variables & lists");
		this.barEl = this.contentEl.createDiv({ cls: "bw-toolbar" });
		this.bodyEl = this.contentEl.createDiv({ cls: "bw-body" });
		this.unsub = this.plugin.store.subscribe(() => {
			this.renderBar();
			this.renderBody();
		});
		this.renderBar();
		this.renderBody();
		if (this.focusList) {
			const el = this.bodyEl.querySelector(`[data-list="${CSS.escape(this.focusList)}"]`);
			el?.scrollIntoView({ block: "center" });
		}
	}
	onClose() {
		this.unsub?.();
		this.contentEl.empty();
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void, disabled = false) {
		const b = parent.createEl("button", { cls: "bw-icon-btn clickable-icon", attr: { "aria-label": label } });
		setIcon(b, icon);
		b.disabled = disabled;
		b.addEventListener("click", onClick);
		return b;
	}

	private renderBar() {
		const store = this.plugin.store;
		this.barEl.empty();
		const tabs = this.barEl.createDiv({ cls: "bw-tabs" });
		for (const [k, label] of [["var", "Variables"], ["list", "Lists"]] as [Kind, string][]) {
			const t = tabs.createEl("button", { text: label, cls: "bw-tab" + (this.tab === k ? " is-active" : "") });
			t.addEventListener("click", () => {
				this.tab = k;
				this.renderBar();
				this.renderBody();
			});
		}
		const right = this.barEl.createDiv({ cls: "bw-bar-right" });
		const search = right.createEl("input", { type: "search", placeholder: "Filter…", cls: "bw-filter" });
		search.value = this.filter;
		search.addEventListener("input", () => {
			this.filter = search.value.toLowerCase();
			this.renderBody();
		});
		this.iconButton(right, "undo-2", store.canUndo ? `Undo: ${store.undoLabel}` : "Nothing to undo", () => void store.undo(), !store.canUndo);
		this.iconButton(right, "redo-2", store.canRedo ? `Redo: ${store.redoLabel}` : "Nothing to redo", () => void store.redo(), !store.canRedo);
		const add = right.createEl("button", { text: this.tab === "var" ? "New variable" : "New list", cls: "mod-cta" });
		add.addEventListener("click", () => {
			new PromptModal(this.app, this.tab === "var" ? "New variable name" : "New list name", "", (n) => {
				if (this.tab === "var") store.createVar(n);
				else if (store.createList(n)) this.openLists.add(n.trim());
				this.renderBody();
			}, { cta: "Create" }).open();
		});
	}

	private renderBody() {
		this.bodyEl.empty();
		if (this.tab === "var") this.renderVars();
		else this.renderLists();
	}

	private renderVars() {
		const store = this.plugin.store;
		const names = Object.keys(store.variables).filter((n) => n.toLowerCase().includes(this.filter)).sort((a, b) => a.localeCompare(b));
		if (!names.length) {
			this.bodyEl.createEl("p", {
				cls: "setting-item-description bw-empty-hint",
				text: Object.keys(store.variables).length
					? "No variables match."
					: "No variables yet. Create one, then type {{var:name}} in any note. Changing it here updates every note.",
			});
		}
		for (const name of names) {
			const s = new Setting(this.bodyEl).setName(name).setDesc(`{{var:${name}}}`);
			s.addText((t) => {
				t.setPlaceholder("Value").setValue(store.variables[name]);
				t.inputEl.addEventListener("change", () => store.setVar(name, t.inputEl.value));
			});
			s.addExtraButton((b) => b.setIcon("copy").setTooltip("Copy token").onClick(() => this.copy(`{{var:${name}}}`)));
			s.addExtraButton((b) => b.setIcon("search").setTooltip("Find notes using it").onClick(() => void showUsages(this.plugin, "var", name)));
			s.addExtraButton((b) => b.setIcon("pencil").setTooltip("Rename (updates all notes)").onClick(() => this.promptRename("var", name)));
			s.addExtraButton((b) => b.setIcon("trash-2").setTooltip("Delete").onClick(() => store.deleteVar(name)));
		}
	}

	private copy(text: string) {
		void navigator.clipboard.writeText(text).then(() => new Notice("Copied " + text));
	}

	private promptRename(kind: Kind, name: string) {
		new PromptModal(this.app, `Rename "${name}"`, name, (v) => {
			void this.plugin.store.rename(kind, name, v).then((ok) => {
				if (ok && kind === "list" && this.openLists.delete(name)) this.openLists.add(v.trim());
			});
		}, { cta: "Rename" }).open();
	}

	private renderLists() {
		const store = this.plugin.store;
		const names = Object.keys(store.lists).filter((n) => n.toLowerCase().includes(this.filter)).sort((a, b) => a.localeCompare(b));
		if (!names.length) {
			this.bodyEl.createEl("p", {
				cls: "setting-item-description bw-empty-hint",
				text: Object.keys(store.lists).length
					? "No lists match."
					: "No lists yet. Create one, then type {{list:name}} in any note. Edit the items here and every note updates.",
			});
		}
		for (const name of names) {
			const list = store.lists[name];
			const card = this.bodyEl.createEl("details", { cls: "bw-card", attr: { "data-list": name } });
			card.open = this.openLists.has(name);
			card.addEventListener("toggle", () => (card.open ? this.openLists.add(name) : this.openLists.delete(name)));
			const sum = card.createEl("summary");
			sum.createSpan({ text: name, cls: "bw-card-name" });
			sum.createSpan({ text: `${list.items.length} item${list.items.length === 1 ? "" : "s"}`, cls: "bw-card-count" });

			const inner = card.createDiv({ cls: "bw-card-body" });
			new Setting(inner).setName("Display as").addDropdown((d) => {
				(Object.keys(FORMAT_LABELS) as ListFormat[]).forEach((f) => d.addOption(f, FORMAT_LABELS[f]));
				d.setValue(list.format).onChange((v) => store.setFormat(name, v as ListFormat));
			});

			const boxes: HTMLInputElement[] = [];
			const itemsEl = inner.createDiv({ cls: "bw-items" });
			list.items.forEach((item, i) => {
				const row = itemsEl.createDiv({ cls: "bw-item-row" });
				const cb = row.createEl("input", { type: "checkbox" });
				boxes.push(cb);
				const inp = row.createEl("input", { type: "text", cls: "bw-item-input" });
				inp.value = item;
				inp.addEventListener("change", () => {
					const next = [...list.items];
					if (inp.value.trim()) next[i] = inp.value.trim();
					else next.splice(i, 1);
					store.setItems(name, next);
				});
				this.iconButton(row, "arrow-up", "Move up", () => this.move(name, i, -1), i === 0);
				this.iconButton(row, "arrow-down", "Move down", () => this.move(name, i, 1), i === list.items.length - 1);
			});

			const addRow = inner.createDiv({ cls: "bw-add-row" });
			const addInp = addRow.createEl("input", { type: "text", placeholder: "Add an item…" });
			const addOne = () => {
				if (!addInp.value.trim()) return;
				store.addItems(name, [addInp.value]);
			};
			addInp.addEventListener("keydown", (e) => {
				if ((e as KeyboardEvent).key === "Enter") {
					e.preventDefault();
					addOne();
				}
			});
			addRow.createEl("button", { text: "Add" }).addEventListener("click", addOne);

			const many = inner.createEl("textarea", { cls: "bw-many", attr: { rows: "3", placeholder: "Add many: one item per line" } });
			const actions = inner.createDiv({ cls: "bw-actions" });
			const btn = (text: string, fn: () => void, cls = "") => actions.createEl("button", { text, cls }).addEventListener("click", fn);
			btn("Add all", () => store.addItems(name, many.value.split("\n")), "mod-cta");
			btn("Remove selected", () => {
				const idx = boxes.map((b, i) => (b.checked ? i : -1)).filter((i) => i >= 0);
				if (!idx.length) return void new Notice("Tick the items you want to remove.");
				store.removeAt(name, idx);
			}, "mod-warning");
			btn("Sort A–Z", () => store.setItems(name, [...list.items].sort((a, b) => a.localeCompare(b)), `sort ${name}`));
			btn("Copy token", () => this.copy(`{{list:${name}}}`));
			btn("Used in…", () => void showUsages(this.plugin, "list", name));
			btn("Rename", () => this.promptRename("list", name));
			btn("Delete list", () => store.deleteList(name), "mod-warning");
		}
	}

	private move(name: string, i: number, dir: -1 | 1) {
		const items = [...this.plugin.store.lists[name].items];
		const j = i + dir;
		if (j < 0 || j >= items.length) return;
		[items[i], items[j]] = [items[j], items[i]];
		this.plugin.store.setItems(name, items, `reorder ${name}`);
	}
}
