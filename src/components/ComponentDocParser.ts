import { ComponentMeta, ComponentParamMeta } from "./ComponentMeta";

export class ComponentDocParser {
	/**
	 * Parse @daf-component, @summary, @daf-param from the top comment block.
	 * Works with /** ... *\/ style.
	 */
	parseFromPhpContent(componentName: string, content: string): ComponentMeta {
		const meta: ComponentMeta = { name: componentName, params: [] };

		// Only scan first N chars for speed (top of file)
		const head = content.slice(0, 6000);

		// Find first docblock
		const mBlock = head.match(/\/\*\*[\s\S]*?\*\//);
		if (!mBlock) return meta;

		const block = mBlock[0];

		// summary: allow multi-line summary, stop when another @tag appears
		const sumMatch = block.match(/@daf-summary\s+([\s\S]*?)(?=\n\s*\*\s*@|\*\/)/);
		if (sumMatch) {
			meta.summary = this.cleanDocText(sumMatch[1]);
		}

		// params: multiple lines
		// const paramRegex =
		// 	/@daf-param\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z0-9_\\\|\[\]]+)\s+(required|optional)(?:\s+default=([^\s-]+))?\s*(?:-\s*(.*))?/g;
		const paramRegex =
			/@daf-param\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z0-9_\\|[\]]+)\s+(required|optional)(?:\s+default=(?:"([^"]*)"|'([^']*)'|`([^`]*)`|([^\s]+)))?\s*(?:-\s*(.*))?/g;

		let pm: RegExpExecArray | null;
		while ((pm = paramRegex.exec(block)) !== null) {
			const defaultValue =
				pm[4] ?? pm[5] ?? pm[6] ?? pm[7]; // one of the capture groups

			const p: ComponentParamMeta = {
				name: pm[1].trim(),
				type: pm[2].trim(),
				required: (pm[3] ?? "optional").trim() === "required",
				defaultValue: defaultValue && defaultValue != " " ? defaultValue?.trim() : defaultValue,
				description: pm[8]?.trim(),
			};
			meta.params.push(p);
		}

		const noteRegex = /@daf-note\s+([^\n\r*].*)/g;
		let nm: RegExpExecArray | null;
		meta.notes = [];
		while ((nm = noteRegex.exec(block)) !== null) {
			const note = this.cleanDocText(nm[1]);
			if (note) meta.notes.push(note);
		}

		return meta;
	}

	private cleanDocText(s: string): string {
		// Remove leading "*" formatting, trim whitespace
		return s
			.split("\n")
			.map((line) => line.replace(/^\s*\*\s?/, ""))
			.join("\n")
			.trim();
	}
}
