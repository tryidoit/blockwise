import { Editor, EditorPosition, EditorSuggest, EditorSuggestContext, EditorSuggestTriggerInfo, FuzzySuggestModal, TFile, moment, setIcon } from "obsidian";
import type BlockwisePlugin from "./main";
import { COLORS, TurnKind, applyColor, insertAtCursor, toggleWrap, turnInto } from "./format";
import { TokenPickerModal } from "./manager";

export interface Block {
	id: string;
	title: string;
	desc: string;
	icon: string;
	keywords?: string;
	turn?: TurnKind;
	run: (plugin: BlockwisePlugin, editor: Editor) => void;
}

const turnBlock = (id: TurnKind, title: string, desc: string, icon: string, keywords = ""): Block => ({
	id, title, desc, icon, keywords, turn: id, run: (_p, e) => turnInto(e, id),
});
const insertBlock = (id: string, title: string, desc: string, icon: string, text: string, keywords = ""): Block => ({
	id, title, desc, icon, keywords, run: (_p, e) => insertAtCursor(e, text),
});

const callout = (type: string, title: string, icon: string, keywords = "") =>
	insertBlock(`callout-${type}`, `Callout: ${title}`, "Highlighted box", icon, `> [!${type}] ${title}\n> $|`, `callout box ${keywords}`);

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export const BLOCKS: Block[] = [
	turnBlock("text", "Text", "Plain paragraph", "type", "paragraph normal"),
	turnBlock("h1", "Heading 1", "Big section heading", "heading-1", "title h1"),
	turnBlock("h2", "Heading 2", "Medium section heading", "heading-2", "h2"),
	turnBlock("h3", "Heading 3", "Small section heading", "heading-3", "h3"),
	turnBlock("bullet", "Bulleted list", "Simple bullet list", "list", "ul"),
	turnBlock("numbered", "Numbered list", "Ordered list", "list-ordered", "ol"),
	turnBlock("todo", "To-do list", "Checklist with checkboxes", "check-square", "task checkbox"),
	turnBlock("quote", "Quote", "Block quote", "quote", "blockquote"),
	insertBlock("toggle", "Toggle", "Collapsible block", "chevron-right-square", "> [!note]- Toggle\n> $|", "collapse fold details"),
	callout("info", "Info", "info"),
	callout("tip", "Tip", "lightbulb", "hint"),
	callout("warning", "Warning", "alert-triangle", "caution"),
	callout("danger", "Danger", "octagon-alert", "error"),
	callout("success", "Success", "check-circle", "done"),
	callout("question", "Question", "help-circle", "faq"),
	insertBlock("divider", "Divider", "Horizontal line", "minus", "---\n", "hr line separator"),
	insertBlock("code", "Code block", "Fenced code", "code", "```\n$|\n```\n", "snippet"),
	insertBlock("table", "Table", "3 columns, 1 row", "table", "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| $| |  |  |\n", "grid"),
	insertBlock("math", "Math block", "LaTeX equation", "sigma", "$$\n$|\n$$\n", "latex equation"),
	insertBlock("toc", "Table of contents", "Links to this note's headings", "list-tree", "```bw-toc\n```\n", "toc outline contents"),
	insertBlock("highlight", "Highlight", "==Highlighted text==", "highlighter", "==$|==", "mark"),
	insertBlock("inline-code", "Inline code", "Monospace text", "terminal", "`$|`", "mono"),
	{
		id: "date", title: "Today's date", desc: moment().format("YYYY-MM-DD"), icon: "calendar", keywords: "today now",
		run: (_p, e) => insertAtCursor(e, moment().format("YYYY-MM-DD")),
	},
	{
		id: "time", title: "Current time", desc: moment().format("HH:mm"), icon: "clock", keywords: "now",
		run: (_p, e) => insertAtCursor(e, moment().format("HH:mm")),
	},
	{
		id: "variable", title: "Variable", desc: "Insert a value shared by all notes", icon: "braces", keywords: "var shared global",
		run: (p, e) => new TokenPickerModal(p, e, "var").open(),
	},
	{
		id: "list", title: "List (shared)", desc: "Insert a list shared by all notes", icon: "list-checks", keywords: "shared global items",
		run: (p, e) => new TokenPickerModal(p, e, "list").open(),
	},
	...COLORS.map<Block>((c) => ({
		id: `color-${c}`, title: `${cap(c)} text`, desc: "Colored text", icon: "palette", keywords: "color colour text",
		run: (_p, e) => applyColor(e, c, false),
	})),
	...COLORS.map<Block>((c) => ({
		id: `bg-${c}`, title: `${cap(c)} background`, desc: "Colored highlight", icon: "paint-bucket", keywords: "color colour background highlight",
		run: (_p, e) => applyColor(e, c, true),
	})),
	{ id: "bold", title: "Bold", desc: "**Bold text**", icon: "bold", keywords: "strong", run: (_p, e) => toggleWrap(e, "**") },
	{ id: "italic", title: "Italic", desc: "*Italic text*", icon: "italic", keywords: "emphasis", run: (_p, e) => toggleWrap(e, "*") },
	{ id: "strike", title: "Strikethrough", desc: "~~Crossed out~~", icon: "strikethrough", keywords: "cross", run: (_p, e) => toggleWrap(e, "~~") },
];

function inCodeOrFrontmatter(editor: Editor, line: number): boolean {
	if (editor.getLine(0).trim() === "---") {
		for (let i = 1; i < editor.lineCount(); i++) {
			if (editor.getLine(i).trim() === "---") {
				if (line <= i) return true;
				break;
			}
		}
	}
	let open = false;
	for (let i = 0; i < line; i++) if (/^\s*(```|~~~)/.test(editor.getLine(i))) open = !open;
	return open;
}

export class SlashSuggest extends EditorSuggest<Block> {
	constructor(private plugin: BlockwisePlugin) {
		super(plugin.app);
		this.limit = 40;
	}

	onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!this.plugin.data.settings.slashMenu) return null;
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const m = /(?:^|\s)\/([\w-]*)$/.exec(before);
		if (!m || inCodeOrFrontmatter(editor, cursor.line)) return null;
		return { start: { line: cursor.line, ch: cursor.ch - m[1].length - 1 }, end: cursor, query: m[1] };
	}

	getSuggestions(ctx: EditorSuggestContext): Block[] {
		const q = ctx.query.toLowerCase().replace(/-/g, " ");
		if (!q) return BLOCKS.slice(0, 40);
		const score = (b: Block) => {
			const t = b.title.toLowerCase();
			if (t.startsWith(q)) return 0;
			if (t.includes(q)) return 1;
			if ((b.keywords ?? "").toLowerCase().includes(q) || b.id.includes(q)) return 2;
			return 9;
		};
		return BLOCKS.map((b) => ({ b, s: score(b) })).filter((x) => x.s < 9).sort((a, b) => a.s - b.s).map((x) => x.b);
	}

	renderSuggestion(b: Block, el: HTMLElement) {
		el.addClass("bw-slash-item");
		setIcon(el.createDiv({ cls: "bw-slash-icon" }), b.icon);
		const t = el.createDiv({ cls: "bw-slash-text" });
		t.createDiv({ cls: "bw-slash-title", text: b.title });
		t.createDiv({ cls: "bw-slash-desc", text: b.desc });
	}

	selectSuggestion(b: Block) {
		const ctx = this.context;
		if (!ctx) return;
		ctx.editor.replaceRange("", ctx.start, ctx.end);
		ctx.editor.setCursor(ctx.start);
		b.run(this.plugin, ctx.editor);
	}
}

/** Command-palette / context-menu picker for the same blocks (handy on mobile). */
export class BlockPickerModal extends FuzzySuggestModal<Block> {
	constructor(private plugin: BlockwisePlugin, private editor: Editor, private filter: (b: Block) => boolean, placeholder: string) {
		super(plugin.app);
		this.setPlaceholder(placeholder);
	}
	getItems() {
		return BLOCKS.filter(this.filter);
	}
	getItemText(b: Block) {
		return `${b.title} — ${b.desc}`;
	}
	onChooseItem(b: Block) {
		b.run(this.plugin, this.editor);
	}
}
