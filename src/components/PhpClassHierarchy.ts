type PhpClassInfo = {
	fqcn: string;
	parentFqcn: string | null;
	filePath: string;
};

function normalizePhpTypeName(typeName: string): string {
	return typeName.replace(/^\\+/, "").trim();
}

function parseUseAliases(content: string): Map<string, string> {
	const map = new Map<string, string>();
	const useRegex = /^\s*use\s+([^;{]+);/gm;
	let m: RegExpExecArray | null;

	while ((m = useRegex.exec(content)) !== null) {
		const clause = m[1].trim();
		if (!clause) continue;
		if (/^(function|const)\s+/i.test(clause)) continue;

		const asMatch = clause.match(/^(.+?)\s+as\s+([A-Za-z_][A-Za-z0-9_]*)$/i);
		if (asMatch) {
			map.set(asMatch[2], normalizePhpTypeName(asMatch[1]));
			continue;
		}

		const full = normalizePhpTypeName(clause);
		const short = full.split("\\").pop();
		if (short) map.set(short, full);
	}

	return map;
}

function resolveTypeName(typeName: string, namespace: string, useAliases: Map<string, string>): string {
	const raw = typeName.trim();
	if (!raw) return "";

	if (raw.startsWith("\\")) {
		return normalizePhpTypeName(raw);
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

function parseClassInfos(content: string, filePath: string): PhpClassInfo[] {
	const namespaceMatch = content.match(/^\s*namespace\s+([^;{]+)\s*;/m);
	const namespace = normalizePhpTypeName(namespaceMatch?.[1] ?? "");
	const useAliases = parseUseAliases(content);
	const out: PhpClassInfo[] = [];

	const classRegex = /(?:^|\s)(?:abstract\s+|final\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:extends\s+([\\A-Za-z_][\\A-Za-z0-9_]*))?/g;
	let m: RegExpExecArray | null;
	while ((m = classRegex.exec(content)) !== null) {
		const className = m[1];
		const parentRaw = (m[2] ?? "").trim();
		if (!className) continue;

		const fqcn = namespace ? `${namespace}\\${className}` : className;
		const parentFqcn = parentRaw ? resolveTypeName(parentRaw, namespace, useAliases) : null;
		out.push({ fqcn, parentFqcn, filePath });
	}

	return out;
}

function computeComponentClassFqcns(classInfos: PhpClassInfo[]): Set<string> {
	const parentByClass = new Map<string, string | null>();
	for (const info of classInfos) {
		parentByClass.set(info.fqcn, info.parentFqcn);
	}

	const memo = new Map<string, boolean>();
	const visiting = new Set<string>();

	const isComponentBase = (fqcn: string | null): boolean => {
		if (!fqcn) return false;
		return fqcn === "DafCore\\Component";
	};

	const classIsComponent = (fqcn: string): boolean => {
		if (memo.has(fqcn)) return memo.get(fqcn) ?? false;
		if (visiting.has(fqcn)) return false;
		visiting.add(fqcn);

		const parent = parentByClass.get(fqcn) ?? null;
		if (!parent) {
			memo.set(fqcn, false);
			visiting.delete(fqcn);
			return false;
		}

		if (isComponentBase(parent)) {
			memo.set(fqcn, true);
			visiting.delete(fqcn);
			return true;
		}

		const result = parentByClass.has(parent) ? classIsComponent(parent) : false;
		memo.set(fqcn, result);
		visiting.delete(fqcn);
		return result;
	};

	const out = new Set<string>();
	for (const info of classInfos) {
		if (classIsComponent(info.fqcn)) {
			out.add(info.fqcn);
		}
	}

	return out;
}

export function findComponentClassFiles(entries: Array<{ filePath: string; text: string }>): Set<string> {
	const classInfos: PhpClassInfo[] = [];
	for (const entry of entries) {
		classInfos.push(...parseClassInfos(entry.text, entry.filePath));
	}

	const componentFqcns = computeComponentClassFqcns(classInfos);
	const files = new Set<string>();
	for (const info of classInfos) {
		if (componentFqcns.has(info.fqcn)) {
			files.add(info.filePath);
		}
	}

	return files;
}
