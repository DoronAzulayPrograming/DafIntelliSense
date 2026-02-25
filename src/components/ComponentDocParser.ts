import { ComponentMeta, ComponentParamMeta } from "./ComponentMeta";

type ParsedPhpClass = {
	fqcn: string;
	name: string;
	filePath: string;
	parentFqcn: string | null;
	body: string;
};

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

	parseFromClassProperties(
		componentName: string,
		classFilePath: string,
		classTextByFile: Map<string, string>
	): ComponentMeta {
		const classContent = classTextByFile.get(classFilePath) ?? "";
		const metaFromDocs = this.parseFromPhpContent(componentName, classContent);
		const meta: ComponentMeta = {
			name: componentName,
			summary: metaFromDocs.summary,
			notes: metaFromDocs.notes,
			params: [],
		};

		const classMap = this.parseClassMap(classTextByFile);
		const targetClass = this.findTargetClass(componentName, classFilePath, classMap);
		if (!targetClass) {
			meta.params = metaFromDocs.params;
			return meta;
		}

		const lineage = this.collectComponentLineage(targetClass, classMap);
		if (!lineage.length) {
			meta.params = metaFromDocs.params;
			return meta;
		}

		const mergedByName = new Map<string, ComponentParamMeta>();
		for (const cls of lineage) {
			for (const param of this.extractParamsFromClassBody(cls.body)) {
				mergedByName.set(param.name, param);
			}
		}

		meta.params = Array.from(mergedByName.values());
		if (!meta.params.length) {
			// Backward compatibility mode: old @daf-param format is used only when no valid properties exist.
			meta.params = metaFromDocs.params;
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

	private normalizePhpTypeName(typeName: string): string {
		return typeName.replace(/^\\+/, "").trim();
	}

	private parseUseAliases(content: string): Map<string, string> {
		const map = new Map<string, string>();
		const useRegex = /^\s*use\s+([^;{]+);/gm;
		let m: RegExpExecArray | null;

		while ((m = useRegex.exec(content)) !== null) {
			const clause = m[1].trim();
			if (!clause) continue;
			if (/^(function|const)\s+/i.test(clause)) continue;

			const asMatch = clause.match(/^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/i);
			if (asMatch) {
				map.set(asMatch[2], this.normalizePhpTypeName(asMatch[1]));
				continue;
			}

			const full = this.normalizePhpTypeName(clause);
			const short = full.split("\\").pop();
			if (short) map.set(short, full);
		}

		return map;
	}

	private resolveTypeName(typeName: string, namespace: string, useAliases: Map<string, string>): string {
		const raw = typeName.trim();
		if (!raw) return "";

		if (raw.startsWith("\\")) {
			return this.normalizePhpTypeName(raw);
		}

		const parts = raw.split("\\");
		const head = parts[0] ?? "";
		if (head && useAliases.has(head)) {
			const alias = useAliases.get(head) ?? "";
			const tail = parts.slice(1).join("\\");
			return tail ? `${alias}\\${tail}` : alias;
		}

		if (raw.includes("\\")) {
			return namespace ? `${namespace}\\${raw}` : raw;
		}

		if (useAliases.has(raw)) {
			return useAliases.get(raw) ?? raw;
		}

		return namespace ? `${namespace}\\${raw}` : raw;
	}

	private parseClassMap(classTextByFile: Map<string, string>): Map<string, ParsedPhpClass> {
		const out = new Map<string, ParsedPhpClass>();

		for (const [filePath, content] of classTextByFile.entries()) {
			const namespaceMatch = content.match(/^\s*namespace\s+([^;{]+)\s*;/m);
			const namespace = this.normalizePhpTypeName(namespaceMatch?.[1] ?? "");
			const useAliases = this.parseUseAliases(content);

			const classRegex =
				/^\s*(?:abstract\s+|final\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:extends\s+([\\A-Za-z_][\\A-Za-z0-9_]*))?(?:\s+implements\s+[^{\n\r]+)?\s*\{/gm;
			let m: RegExpExecArray | null;

			while ((m = classRegex.exec(content)) !== null) {
				const className = m[1];
				const parentRaw = (m[2] ?? "").trim();
				if (!className) continue;

				const matchText = m[0] ?? "";
				const openBraceIndex = (m.index ?? 0) + matchText.lastIndexOf("{");
				const closeBraceIndex = this.findMatchingBrace(content, openBraceIndex);
				if (closeBraceIndex < 0) continue;

				const fqcn = namespace ? `${namespace}\\${className}` : className;
				const parentFqcn = parentRaw
					? this.resolveTypeName(parentRaw, namespace, useAliases)
					: null;

				const body = content.slice(openBraceIndex + 1, closeBraceIndex);
				out.set(fqcn, {
					fqcn,
					name: className,
					filePath,
					parentFqcn,
					body,
				});

				classRegex.lastIndex = closeBraceIndex + 1;
			}
		}

		return out;
	}

	private findMatchingBrace(content: string, openBraceIndex: number): number {
		let depth = 0;
		for (let i = openBraceIndex; i < content.length; i++) {
			const ch = content[i];
			if (ch === "{") depth++;
			if (ch === "}") {
				depth--;
				if (depth === 0) return i;
			}
		}
		return -1;
	}

	private findTargetClass(
		componentName: string,
		classFilePath: string,
		classMap: Map<string, ParsedPhpClass>
	): ParsedPhpClass | null {
		const fromFile = Array.from(classMap.values()).filter((c) => c.filePath === classFilePath);
		const named = fromFile.find((c) => c.name === componentName);
		if (named) return named;

		const byName = Array.from(classMap.values()).find((c) => c.name === componentName);
		if (byName) return byName;

		const normalizedTargetPath = classFilePath.replace(/\\/g, "/").toLowerCase();
		const byPathSuffix = Array.from(classMap.values()).find((c) =>
			normalizedTargetPath.endsWith(c.filePath.replace(/\\/g, "/").toLowerCase())
		);
		if (byPathSuffix) return byPathSuffix;

		return fromFile[0] ?? byName ?? byPathSuffix ?? null;
	}

	private collectComponentLineage(
		target: ParsedPhpClass,
		classMap: Map<string, ParsedPhpClass>
	): ParsedPhpClass[] {
		const lineage: ParsedPhpClass[] = [];
		const visited = new Set<string>();
		let current: ParsedPhpClass | undefined = target;

		while (current && !visited.has(current.fqcn)) {
			visited.add(current.fqcn);
			lineage.push(current);

			const parentFqcn = current.parentFqcn;
			if (!parentFqcn || parentFqcn === "DafCore\\Component") break;
			current = classMap.get(parentFqcn);
		}

		const hasComponentBase = !!lineage.at(-1)?.parentFqcn && lineage.at(-1)?.parentFqcn === "DafCore\\Component";
		if (!hasComponentBase && !this.hasDafComponentAncestor(target, classMap, new Set<string>())) {
			return [];
		}

		return lineage.reverse();
	}

	private hasDafComponentAncestor(
		start: ParsedPhpClass,
		classMap: Map<string, ParsedPhpClass>,
		visiting: Set<string>
	): boolean {
		if (visiting.has(start.fqcn)) return false;
		visiting.add(start.fqcn);

		const parent = start.parentFqcn;
		if (!parent) return false;
		if (parent === "DafCore\\Component") return true;

		const parentClass = classMap.get(parent);
		if (!parentClass) return false;
		return this.hasDafComponentAncestor(parentClass, classMap, visiting);
	}

	private extractParamsFromClassBody(body: string): ComponentParamMeta[] {
		const out: ComponentParamMeta[] = [];
		const propertyRegex =
			/((?:\/\*\*[\s\S]*?\*\/\s*|\/\/[^\n\r]*\s*)?)((?:(?:public|protected|private|static|readonly)\s+)+)([^;$]+?)\s+\$([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*([^;]*))?;/g;

		let m: RegExpExecArray | null;
		while ((m = propertyRegex.exec(body)) !== null) {
			const docblock = m[1] ?? "";
			const modifiers = (m[2] ?? "").trim();
			const rawType = (m[3] ?? "").trim();
			const propName = (m[4] ?? "").trim();
			const rawDefault = m[5];

			if (!modifiers.includes("public")) continue;
			if (/\bstatic\b/.test(modifiers)) continue;
			if (!rawType) continue;
			if (!/^[A-Z]/.test(propName)) continue;

			const type = rawType.replace(/\s+/g, " ").trim();
			const nullable = this.isNullableType(type);
			const hasDefault = rawDefault !== undefined;
			const defaultValue = hasDefault ? rawDefault.trim() : undefined;

			out.push({
				name: propName,
				type,
				required: !nullable && !hasDefault,
				defaultValue,
				description: this.extractDescriptionFromDocblock(docblock),
			});
		}

		return out;
	}

	private isNullableType(type: string): boolean {
		const t = type.trim();
		if (!t) return false;
		if (t.startsWith("?")) return true;

		const normalized = t.replace(/\s+/g, "");
		const parts = normalized.split(/[|&]/).map((p) => p.toLowerCase());
		return parts.includes("null");
	}

	private extractDescriptionFromDocblock(docblock: string): string | undefined {
		if (!docblock.trim()) return undefined;

		const lineCommentMatch = docblock.match(/^\s*\/\/\s*([^\n\r]*)\s*$/);
		if (lineCommentMatch) {
			const lineText = (lineCommentMatch[1] ?? "").trim();
			return lineText || undefined;
		}

		const body = docblock
			.replace(/^\s*\/\*\*\s*/, "")
			.replace(/\s*\*\/\s*$/, "");
		const lines = body
			.split("\n")
			.map((line) => line.replace(/^\s*\*\s?/, "").trim())
			.filter((line) => line.length > 0 && !line.startsWith("@"));

		const text = lines.join("\n").trim();
		return text || undefined;
	}
}
