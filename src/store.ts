import { App, Notice, TFile } from "obsidian";
import { ListData, ListFormat, PluginData } from "./types";

export type Kind = "var" | "list";
export interface ChangeInfo {
	kind: Kind | "all";
	name?: string;
	/** true when the change came from undo/redo */
	history?: boolean;
}

interface Snapshot {
	variables: Record<string, string>;
	lists: Record<string, ListData>;
}
interface HistoryEntry {
	label: string;
	before: Snapshot;
	after: Snapshot;
	rename?: { kind: Kind; from: string; to: string };
}

const MAX_HISTORY = 200;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function tokenRegex(kind: Kind, name: string): RegExp {
	return new RegExp(`\\{\\{${kind}:\\s*${escapeRe(name)}\\s*(\\|[^{}\\n]*)?\\}\\}`, "g");
}

export function nameError(name: string): string | null {
	if (!name.trim()) return "Name can't be empty.";
	if (/[{}|\n\r]/.test(name)) return "Names can't contain { } | or line breaks.";
	return null;
}

export class Store {
	private undoStack: HistoryEntry[] = [];
	private redoStack: HistoryEntry[] = [];
	private listeners = new Set<(c: ChangeInfo) => void>();

	constructor(private app: App, private data: PluginData, private save: () => void) {}

	subscribe(fn: (c: ChangeInfo) => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}
	private emit(c: ChangeInfo) {
		this.listeners.forEach((fn) => fn(c));
	}

	get variables() {
		return this.data.variables;
	}
	get lists() {
		return this.data.lists;
	}
	get canUndo() {
		return this.undoStack.length > 0;
	}
	get canRedo() {
		return this.redoStack.length > 0;
	}
	get undoLabel() {
		return this.undoStack[this.undoStack.length - 1]?.label;
	}
	get redoLabel() {
		return this.redoStack[this.redoStack.length - 1]?.label;
	}

	private snap(): Snapshot {
		return clone({ variables: this.data.variables, lists: this.data.lists });
	}
	private restore(s: Snapshot) {
		this.data.variables = clone(s.variables);
		this.data.lists = clone(s.lists);
	}

	private commit(label: string, info: ChangeInfo, mutate: () => void, rename?: HistoryEntry["rename"]) {
		const before = this.snap();
		mutate();
		const after = this.snap();
		if (!rename && JSON.stringify(before) === JSON.stringify(after)) return;
		this.undoStack.push({ label, before, after, rename });
		if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
		this.redoStack = [];
		this.save();
		this.emit(info);
	}

	// ---- variables ----
	createVar(name: string, value = ""): boolean {
		name = name.trim();
		const err = nameError(name);
		if (err) return new Notice(err), false;
		if (name in this.data.variables) return new Notice(`Variable "${name}" already exists.`), false;
		this.commit(`create variable ${name}`, { kind: "var", name }, () => (this.data.variables[name] = value));
		return true;
	}
	setVar(name: string, value: string) {
		if (this.data.variables[name] === value) return;
		this.commit(`edit variable ${name}`, { kind: "var", name }, () => (this.data.variables[name] = value));
	}
	deleteVar(name: string) {
		this.commit(`delete variable ${name}`, { kind: "var", name }, () => delete this.data.variables[name]);
	}

	// ---- lists ----
	createList(name: string, items: string[] = [], format: ListFormat = "bullet"): boolean {
		name = name.trim();
		const err = nameError(name);
		if (err) return new Notice(err), false;
		if (name in this.data.lists) return new Notice(`List "${name}" already exists.`), false;
		this.commit(`create list ${name}`, { kind: "list", name }, () => (this.data.lists[name] = { items, format }));
		return true;
	}
	deleteList(name: string) {
		this.commit(`delete list ${name}`, { kind: "list", name }, () => delete this.data.lists[name]);
	}
	setItems(name: string, items: string[], label?: string) {
		const l = this.data.lists[name];
		if (!l) return;
		this.commit(label ?? `edit list ${name}`, { kind: "list", name }, () => (l.items = items));
	}
	addItems(name: string, items: string[]) {
		const l = this.data.lists[name];
		const clean = items.map((s) => s.trim()).filter(Boolean);
		if (!l || !clean.length) return;
		this.setItems(name, [...l.items, ...clean], `add ${clean.length} item(s) to ${name}`);
	}
	removeAt(name: string, indices: number[]) {
		const l = this.data.lists[name];
		if (!l || !indices.length) return;
		const drop = new Set(indices);
		this.setItems(name, l.items.filter((_, i) => !drop.has(i)), `remove ${indices.length} item(s) from ${name}`);
	}
	setFormat(name: string, format: ListFormat) {
		const l = this.data.lists[name];
		if (!l || l.format === format) return;
		this.commit(`change format of ${name}`, { kind: "list", name }, () => (l.format = format));
	}

	// ---- rename (updates every note that references it) ----
	async rename(kind: Kind, from: string, to: string): Promise<boolean> {
		to = to.trim();
		const err = nameError(to);
		if (err) return new Notice(err), false;
		const bag: Record<string, unknown> = kind === "var" ? this.data.variables : this.data.lists;
		if (to === from) return false;
		if (to in bag) return new Notice(`"${to}" already exists.`), false;
		this.commit(`rename ${kind} ${from} → ${to}`, { kind, name: to }, () => {
			bag[to] = bag[from];
			delete bag[from];
		}, { kind, from, to });
		const n = await this.rewrite(kind, from, to);
		new Notice(`Renamed. Updated ${n} note${n === 1 ? "" : "s"}.`);
		return true;
	}

	private async rewrite(kind: Kind, from: string, to: string): Promise<number> {
		const re = tokenRegex(kind, from);
		let n = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			const txt = await this.app.vault.cachedRead(f);
			if (!txt.includes(`{{${kind}:`)) continue;
			re.lastIndex = 0;
			if (!re.test(txt)) continue;
			await this.app.vault.process(f, (t) => t.replace(tokenRegex(kind, from), (_m, p) => `{{${kind}:${to}${p ?? ""}}}`));
			n++;
		}
		return n;
	}

	async findUsages(kind: Kind, name: string): Promise<TFile[]> {
		const out: TFile[] = [];
		const re = tokenRegex(kind, name);
		for (const f of this.app.vault.getMarkdownFiles()) {
			const txt = await this.app.vault.cachedRead(f);
			if (!txt.includes(`{{${kind}:`)) continue;
			re.lastIndex = 0;
			if (re.test(txt)) out.push(f);
		}
		return out;
	}

	// ---- undo / redo ----
	async undo() {
		const e = this.undoStack.pop();
		if (!e) return new Notice("Nothing to undo.");
		this.restore(e.before);
		this.redoStack.push(e);
		if (e.rename) await this.rewrite(e.rename.kind, e.rename.to, e.rename.from);
		this.save();
		this.emit({ kind: "all", history: true });
		new Notice(`Undid: ${e.label}`);
	}
	async redo() {
		const e = this.redoStack.pop();
		if (!e) return new Notice("Nothing to redo.");
		this.restore(e.after);
		this.undoStack.push(e);
		if (e.rename) await this.rewrite(e.rename.kind, e.rename.from, e.rename.to);
		this.save();
		this.emit({ kind: "all", history: true });
		new Notice(`Redid: ${e.label}`);
	}
}
