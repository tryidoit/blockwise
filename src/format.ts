import { Editor } from "obsidian";

export type TurnKind = "text" | "h1" | "h2" | "h3" | "bullet" | "numbered" | "todo" | "quote";

export const COLORS = ["gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;
export type Color = (typeof COLORS)[number];

const PREFIX = /^(\s*)(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)?/;

/** Convert the selected line(s) into another block type. */
export function turnInto(editor: Editor, kind: TurnKind) {
	const from = editor.getCursor("from").line;
	const to = editor.getCursor("to").line;
	const out: string[] = [];
	let n = 1;
	for (let i = from; i <= to; i++) {
		const line = editor.getLine(i);
		const m = PREFIX.exec(line);
		const indent = m ? m[1] : "";
		const rest = line.slice(m ? m[0].length : 0);
		const marker =
			kind === "h1" ? "# " :
			kind === "h2" ? "## " :
			kind === "h3" ? "### " :
			kind === "bullet" ? "- " :
			kind === "numbered" ? `${n++}. ` :
			kind === "todo" ? "- [ ] " :
			kind === "quote" ? "> " : "";
		out.push(indent + marker + rest);
	}
	editor.replaceRange(out.join("\n"), { line: from, ch: 0 }, { line: to, ch: editor.getLine(to).length });
}

/** Wrap or unwrap the selection with markers. */
export function toggleWrap(editor: Editor, open: string, close = open) {
	const sel = editor.getSelection();
	if (sel.length >= open.length + close.length && sel.startsWith(open) && sel.endsWith(close)) {
		editor.replaceSelection(sel.slice(open.length, sel.length - close.length));
		return;
	}
	if (!sel) {
		const c = editor.getCursor();
		editor.replaceSelection(open + close);
		editor.setCursor({ line: c.line, ch: c.ch + open.length });
		return;
	}
	editor.replaceSelection(open + sel + close);
}

const SPAN_RE = /<(span|mark) class="bw-(?:c|bg)-[a-z]+">([\s\S]*?)<\/\1>/g;

export function applyColor(editor: Editor, color: Color, background: boolean) {
	const clean = editor.getSelection().replace(SPAN_RE, "$2");
	const [open, close] = background
		? [`<mark class="bw-bg-${color}">`, "</mark>"]
		: [`<span class="bw-c-${color}">`, "</span>"];
	if (!clean) {
		const c = editor.getCursor();
		editor.replaceSelection(open + close);
		editor.setCursor({ line: c.line, ch: c.ch + open.length });
	} else editor.replaceSelection(open + clean + close);
}

export function clearColor(editor: Editor) {
	const sel = editor.getSelection();
	if (sel) editor.replaceSelection(sel.replace(SPAN_RE, "$2"));
}

/** Insert text at the cursor; "$|" marks where the cursor should end up. */
export function insertAtCursor(editor: Editor, text: string) {
	const idx = text.indexOf("$|");
	const clean = text.replace("$|", "");
	const start = editor.getCursor();
	const lineText = editor.getLine(start.line);
	const needsBreak = /^(---|```|\||>|#|\$\$)/.test(clean) && lineText.trim().length > 0;
	const body = needsBreak ? "\n" + clean : clean;
	editor.replaceRange(body, start);
	const cut = idx >= 0 ? idx : clean.length;
	const lines = (needsBreak ? "\n" : "") + clean.slice(0, cut);
	const parts = lines.split("\n");
	editor.setCursor(
		parts.length === 1
			? { line: start.line, ch: start.ch + cut }
			: { line: start.line + parts.length - 1, ch: parts[parts.length - 1].length }
	);
}
