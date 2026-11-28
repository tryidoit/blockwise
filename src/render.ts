import { App, MarkdownView, editorLivePreviewField } from "obsidian";
import { EditorView, Decoration, DecorationSet, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import type BlockwisePlugin from "./main";
import { Kind } from "./store";
import { ListFormat } from "./types";

export const TOKEN_SRC = String.raw`\{\{(var|list):([^{}|\n]+?)(?:\|([^{}\n]*))?\}\}`;
const FORMATS: ListFormat[] = ["bullet", "numbered", "todo", "inline"];

interface Resolved {
	kind: Kind;
	name: string;
	missing: boolean;
	text: string;
	items: string[];
	format: ListFormat;
	sig: string;
}

function resolve(plugin: BlockwisePlugin, kind: Kind, rawName: string, param?: string): Resolved {
	const name = rawName.trim();
	const store = plugin.store;
	if (kind === "var") {
		const v = store.variables[name];
		const text = v ?? `⚠ ${name}`;
		return { kind, name, missing: v === undefined, text, items: [], format: "inline", sig: `v|${text}` };
	}
	const l = store.lists[name];
	const p = (param ?? "").trim().toLowerCase() as ListFormat;
	const format = FORMATS.includes(p) ? p : l?.format ?? "bullet";
	const items = l?.items ?? [];
	return {
		kind,
		name,
		missing: !l,
		text: l ? items.join(", ") : `⚠ ${name}`,
		items,
		format,
		sig: `l|${format}|${l ? items.join("\u0001") : "missing"}`,
	};
}

function build(plugin: BlockwisePlugin, r: Resolved, alone: boolean): HTMLElement {
	let el: HTMLElement;
	const block = r.kind === "list" && !r.missing && alone && r.format !== "inline" && r.items.length > 0;
	if (block) {
		el = document.createElement(r.format === "numbered" ? "ol" : "ul");
		el.addClass("bw-token", "bw-list");
		if (r.format === "todo") el.addClass("bw-todo");
		for (const it of r.items) el.createEl("li", { text: it });
	} else {
		el = document.createElement("span");
		el.addClass("bw-token", r.kind === "var" ? "bw-var" : "bw-list-inline");
		el.setText(r.kind === "list" && !r.missing && r.items.length === 0 ? "(empty list)" : r.text);
		if (r.kind === "list" && !r.missing && r.items.length === 0) el.addClass("bw-empty");
	}
	if (r.missing) el.addClass("bw-missing");
	el.setAttr("aria-label", `${r.kind === "var" ? "Variable" : "List"}: ${r.name}`);
	el.addEventListener("click", (e) => {
		if (!plugin.data.settings.clickToEdit) return;
		e.preventDefault();
		e.stopPropagation();
		plugin.editToken(r.kind, r.name);
	});
	return el;
}

// ---------------- Reading mode ----------------
export function processReading(plugin: BlockwisePlugin, root: HTMLElement) {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	let n: Node | null;
	while ((n = walker.nextNode())) {
		const t = n as Text;
		if (t.nodeValue?.includes("{{") && !t.parentElement?.closest("code, pre, .bw-token")) nodes.push(t);
	}
	for (const t of nodes) {
		const text = t.nodeValue ?? "";
		const re = new RegExp(TOKEN_SRC, "g");
		const parent = t.parentElement;
		const frag = document.createDocumentFragment();
		let last = 0;
		let m: RegExpExecArray | null;
		let replacedParent = false;
		while ((m = re.exec(text))) {
			const alone = !!parent && parent.tagName === "P" && parent.childNodes.length === 1 && text.trim() === m[0];
			const r = resolve(plugin, m[1] as Kind, m[2], m[3]);
			const el = build(plugin, r, alone);
			if (alone && (el.tagName === "UL" || el.tagName === "OL")) {
				parent!.replaceWith(el);
				replacedParent = true;
				break;
			}
			frag.append(text.slice(last, m.index), el);
			last = m.index + m[0].length;
		}
		if (replacedParent) continue;
		if (last === 0) continue;
		frag.append(text.slice(last));
		t.replaceWith(frag);
	}
}

// ---------------- Live Preview ----------------
export const refreshEffect = StateEffect.define<null>();

class TokenWidget extends WidgetType {
	constructor(private plugin: BlockwisePlugin, private r: Resolved, private alone: boolean) {
		super();
	}
	eq(o: TokenWidget) {
		return o.r.sig === this.r.sig && o.r.name === this.r.name && o.alone === this.alone;
	}
	toDOM() {
		return build(this.plugin, this.r, this.alone);
	}
	ignoreEvent(e: Event) {
		return e.type !== "click" ? false : this.plugin.data.settings.clickToEdit;
	}
}

function fencedLines(view: EditorView, upTo: number): Set<number> {
	const out = new Set<number>();
	let open = false;
	for (let i = 1; i <= upTo; i++) {
		const line = view.state.doc.line(i).text;
		if (/^\s*(```|~~~)/.test(line)) {
			out.add(i);
			open = !open;
		} else if (open) out.add(i);
	}
	return out;
}

export function livePreviewExtension(plugin: BlockwisePlugin) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}
			update(u: ViewUpdate) {
				if (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some((t) => t.effects.some((e) => e.is(refreshEffect)))) {
					this.decorations = this.build(u.view);
				}
			}
			build(view: EditorView): DecorationSet {
				const b = new RangeSetBuilder<Decoration>();
				if (!view.state.field(editorLivePreviewField, false)) return b.finish();
				const doc = view.state.doc;
				let fenced: Set<number> | null = null;
				for (const { from, to } of view.visibleRanges) {
					const text = doc.sliceString(from, to);
					const re = new RegExp(TOKEN_SRC, "g");
					let m: RegExpExecArray | null;
					while ((m = re.exec(text))) {
						const s = from + m.index;
						const e = s + m[0].length;
						if (view.state.selection.ranges.some((r) => r.from <= e && r.to >= s)) continue;
						const line = doc.lineAt(s);
						if (!fenced) fenced = fencedLines(view, doc.lineAt(to).number);
						if (fenced.has(line.number)) continue;
						const before = line.text.slice(0, s - line.from);
						if ((before.match(/`/g)?.length ?? 0) % 2 === 1) continue;
						const alone = line.text.trim() === m[0];
						b.add(s, e, Decoration.replace({ widget: new TokenWidget(plugin, resolve(plugin, m[1] as Kind, m[2], m[3]), alone) }));
					}
				}
				return b.finish();
			}
		},
		{ decorations: (v) => v.decorations }
	);
}

export function refreshAll(app: App) {
	app.workspace.iterateAllLeaves((leaf) => {
		const v = leaf.view;
		if (!(v instanceof MarkdownView)) return;
		const cm = (v.editor as unknown as { cm?: EditorView }).cm;
		cm?.dispatch({ effects: refreshEffect.of(null) });
		if (v.getMode() === "preview") v.previewMode.rerender(true);
	});
}
