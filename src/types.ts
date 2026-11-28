export type ListFormat = "bullet" | "numbered" | "todo" | "inline";

export interface ListData {
	items: string[];
	format: ListFormat;
}

export interface BackupSettings {
	clientId: string;
	clientSecret: string;
	intervalEnabled: boolean;
	intervalMinutes: number;
	onStartup: boolean;
	onCreate: boolean;
	onModify: boolean;
	onVariableChange: boolean;
	/** Wait this long after the last triggering event before backing up. */
	debounceMinutes: number;
	/** Never back up more often than this. */
	minGapMinutes: number;
	keep: number;
	includeConfig: boolean;
	excludeFolders: string;
}

export interface BlockwiseSettings {
	slashMenu: boolean;
	clickToEdit: boolean;
	backup: BackupSettings;
}

export interface PluginData {
	settings: BlockwiseSettings;
	variables: Record<string, string>;
	lists: Record<string, ListData>;
}

export const DEFAULT_DATA: PluginData = {
	settings: {
		slashMenu: true,
		clickToEdit: true,
		backup: {
			clientId: "",
			clientSecret: "",
			intervalEnabled: true,
			intervalMinutes: 60,
			onStartup: false,
			onCreate: false,
			onModify: false,
			onVariableChange: true,
			debounceMinutes: 5,
			minGapMinutes: 10,
			keep: 10,
			includeConfig: true,
			excludeFolders: ".trash",
		},
	},
	variables: {},
	lists: {},
};

export function mergeData(raw: Partial<PluginData> | null): PluginData {
	const d: PluginData = JSON.parse(JSON.stringify(DEFAULT_DATA));
	if (!raw) return d;
	Object.assign(d.settings, raw.settings ?? {});
	d.settings.backup = Object.assign(d.settings.backup, raw.settings?.backup ?? {});
	d.variables = raw.variables ?? {};
	d.lists = raw.lists ?? {};
	return d;
}
