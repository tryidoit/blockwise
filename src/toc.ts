import type BlockwisePlugin from "./main";

export function registerToc(plugin: BlockwisePlugin) {
	plugin.registerMarkdownCodeBlockProcessor("bw-toc", (_src, el, ctx) => {
		const { app } = plugin;
		const file = app.vault.getFileByPath(ctx.sourcePath);
		const headings = (file && app.metadataCache.getFileCache(file)?.headings) ?? [];
		el.addClass("bw-toc");
		if (!headings.length) {
			el.createDiv({ text: "No headings yet.", cls: "bw-empty" });
			return;
		}
		const min = Math.min(...headings.map((h) => h.level));
		for (const h of headings) {
			const row = el.createDiv({ cls: "bw-toc-row" });
			row.style.paddingLeft = `${(h.level - min) * 1.1}em`;
			const a = row.createEl("a", { text: h.heading, cls: "internal-link" });
			a.addEventListener("click", (e) => {
				e.preventDefault();
				void app.workspace.openLinkText(`${ctx.sourcePath}#${h.heading}`, ctx.sourcePath);
			});
		}
	});
}
