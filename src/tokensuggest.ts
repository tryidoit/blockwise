import { Editor, EditorPosition, EditorSuggest, EditorSuggestContext, EditorSuggestTriggerInfo, TFile, setIcon } from "obsidian";
import type BlockwisePlugin from "./main";
import { Kind } from "./store";

interface Item {
	kind: Kind;
	name: string;
}

/** Typing {{ offers your variables and lists. */
export class TokenSuggest extends EditorSuggest<Item> {
	constructor(private plugin: BlockwisePlugin) {
		super(plugin.app);
	}

	onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const m = /\{\{([^{}\n]*)$/.exec(before);
		if (!m) return null;
		return { start: { line: cursor.line, ch: cursor.ch - m[0].length }, end: cursor, query: m[1] };
	}

	getSuggestions(ctx: EditorSuggestContext): Item[] {
		const q = ctx.query.replace(/^(var|list):?/i, "").trim().toLowerCase();
		const { variables, lists } = this.plugin.store;
		const items: Item[] = [
			...Object.keys(variables).map((name): Item => ({ kind: "var", name })),
			...Object.keys(lists).map((name): Item => ({ kind: "list", name })),
		];
		return items.filter((i) => i.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
	}

	renderSuggestion(item: Item, el: HTMLElement) {
		el.addClass("bw-slash-item");
		setIcon(el.createDiv({ cls: "bw-slash-icon" }), item.kind === "var" ? "braces" : "list-checks");
		const t = el.createDiv({ cls: "bw-slash-text" });
		t.createDiv({ cls: "bw-slash-title", text: item.name });
		const preview = item.kind === "var"
			? this.plugin.store.variables[item.name]
			: `${this.plugin.store.lists[item.name].items.length} items`;
		t.createDiv({ cls: "bw-slash-desc", text: preview || (item.kind === "var" ? "(empty)" : "") });
	}

	selectSuggestion(item: Item) {
		const ctx = this.context;
		if (!ctx) return;
		const { editor, start, end } = ctx;
		const after = editor.getLine(end.line).slice(end.ch);
		const to = { line: end.line, ch: end.ch + (after.startsWith("}}") ? 2 : 0) };
		const token = `{{${item.kind}:${item.name}}}`;
		editor.replaceRange(token, start, to);
		editor.setCursor({ line: start.line, ch: start.ch + token.length });
	}
}
