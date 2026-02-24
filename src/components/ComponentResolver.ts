import * as vscode from "vscode";
import * as path from "path";
import { DafNamespace } from "../namespaces/DafNamespace";
import { FsGateway } from "../infra/FsGateway";
import { PharGateway } from "../infra/PharGateway";

function isPharUri(p: string): boolean {
	return p.startsWith("phar://");
}

function normalizePhpTypeName(typeName: string): string {
	return typeName.replace(/^\\+/, "").trim();
}

function normalizeTagPathName(name: string): string {
	return name.replace(/^\\+|\\+$/g, "").trim();
}

function isUppercaseComponentName(name: string): boolean {
	return /^[A-Z][A-Za-z0-9_]*$/.test(name);
}

function componentNameFromViewPath(filePath: string): string | null {
	const baseName = path.basename(filePath);
	if (!baseName.endsWith(".view.php")) return null;
	const name = baseName.slice(0, -".view.php".length);
	return isUppercaseComponentName(name) ? name : null;
}

function componentNameFromPhpPath(filePath: string): string | null {
	const baseName = path.basename(filePath);
	if (!baseName.endsWith(".php") || baseName.endsWith(".view.php")) return null;
	const name = baseName.slice(0, -".php".length);
	return isUppercaseComponentName(name) ? name : null;
}

export type ResolvedComponentFiles = {
	viewFs?: string;
	classFs?: string;
};

export class ComponentResolver {
	private pharViewIndexByBase = new Map<string, Map<string, string>>();
	private pharClassIndexByBase = new Map<string, Map<string, string>>();
	private pharIndexBuildFailures = new Set<string>();

	constructor(private fs: FsGateway, private phar: PharGateway) {}

	private async existsAny(p: string): Promise<boolean> {
		if (!isPharUri(p)) return this.fs.existsFs(p);
		return this.phar.existsPharUri(p);
	}

	private parseUseAliases(content: string): Map<string, string> {
		const map = new Map<string, string>();
		const useRegex = /^\s*use\s+([^;{]+);/gm;
		let m: RegExpExecArray | null;

		while ((m = useRegex.exec(content)) !== null) {
			const clause = m[1].trim();
			if (!clause) continue;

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

	private hasComponentSubclass(content: string): boolean {
		const useAliases = this.parseUseAliases(content);
		const classParents = new Map<string, string>();
		const classRegex = /(?:^|\s)(?:abstract\s+|final\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:extends\s+([\\A-Za-z_][\\A-Za-z0-9_]*))?/g;

		let m: RegExpExecArray | null;
		while ((m = classRegex.exec(content)) !== null) {
			const className = m[1];
			const parentRaw = (m[2] ?? "").trim();
			if (!className || !parentRaw) continue;
			classParents.set(className, parentRaw);
		}

		const isComponentType = (rawParent: string): boolean => {
			const parent = normalizePhpTypeName(rawParent);
			if (!parent) return false;
			if (parent === "DafCore\\Component") return true;
			if (parent === "Component" && useAliases.get("Component") === "DafCore\\Component") return true;
			if (!parent.includes("\\") && (parent === "Component" || parent.endsWith("\\Component"))) return true;
			return false;
		};

		const cache = new Map<string, boolean>();
		const visiting = new Set<string>();

		const classIsComponent = (className: string): boolean => {
			if (cache.has(className)) return cache.get(className) ?? false;
			if (visiting.has(className)) return false;
			visiting.add(className);

			const parent = classParents.get(className);
			if (!parent) {
				cache.set(className, false);
				visiting.delete(className);
				return false;
			}

			if (isComponentType(parent)) {
				cache.set(className, true);
				visiting.delete(className);
				return true;
			}

			const parentSimple = parent.replace(/^\\+/, "").split("\\").pop() ?? "";
			const result = parentSimple ? classIsComponent(parentSimple) : false;
			cache.set(className, result);
			visiting.delete(className);
			return result;
		};

		for (const className of classParents.keys()) {
			if (classIsComponent(className)) return true;
		}

		return false;
	}

	private async readText(p: string): Promise<string | null> {
		if (isPharUri(p)) return this.phar.readPharUriText(p);
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(p));
			return Buffer.from(bytes).toString("utf8");
		} catch {
			return null;
		}
	}

	private async materializeToFsPath(p: string, context: vscode.ExtensionContext): Promise<string | null> {
		if (!isPharUri(p)) return p;
		return this.phar.extractFileToCache(p, context);
	}

	private async resolveDirectCandidate(
		viewCandidate: string,
		classCandidate: string,
		context: vscode.ExtensionContext
	): Promise<ResolvedComponentFiles | null> {
		const out: ResolvedComponentFiles = {};

		if (await this.existsAny(viewCandidate)) {
			out.viewFs = await this.materializeToFsPath(viewCandidate, context) ?? undefined;
		}

		if (await this.existsAny(classCandidate)) {
			const classText = await this.readText(classCandidate);
			if (classText && this.hasComponentSubclass(classText)) {
				out.classFs = await this.materializeToFsPath(classCandidate, context) ?? undefined;
			}
		}

		if (!out.viewFs && !out.classFs) return null;
		return out;
	}

	private async ensurePharBaseIndex(base: string): Promise<{ views: Map<string, string>; classes: Map<string, string> }> {
		const views = this.pharViewIndexByBase.get(base);
		const classes = this.pharClassIndexByBase.get(base);
		if (views && classes) return { views, classes };

		if (this.pharIndexBuildFailures.has(base)) {
			return { views: new Map<string, string>(), classes: new Map<string, string>() };
		}

		const files = await this.phar.listPhpFilesUnder(base);
		if (files.length === 0) {
			this.pharIndexBuildFailures.add(base);
			return { views: new Map<string, string>(), classes: new Map<string, string>() };
		}

		const byViewName = new Map<string, string>();
		const byClassName = new Map<string, string>();
		for (const f of files) {
			const viewName = componentNameFromViewPath(f);
			if (viewName && !byViewName.has(viewName)) {
				byViewName.set(viewName, f);
				continue;
			}

			const className = componentNameFromPhpPath(f);
			if (!className || byClassName.has(className)) continue;

			const text = await this.readText(f);
			if (!text || !this.hasComponentSubclass(text)) continue;
			byClassName.set(className, f);
		}

		this.pharViewIndexByBase.set(base, byViewName);
		this.pharClassIndexByBase.set(base, byClassName);
		return { views: byViewName, classes: byClassName };
	}

	private async resolveFromPharIndex(
		componentName: string,
		namespaces: DafNamespace[],
		context: vscode.ExtensionContext
	): Promise<ResolvedComponentFiles | null> {
		for (const ns of namespaces) {
			if (ns.kind !== "wildcard") continue;
			const base = ns.baseDirFs;
			if (!isPharUri(base)) continue;

			const byName = await this.ensurePharBaseIndex(base);
			const pharView = byName.views.get(componentName);
			const pharClass = byName.classes.get(componentName);
			if (!pharView && !pharClass) continue;

			const out: ResolvedComponentFiles = {};
			if (pharView) out.viewFs = await this.materializeToFsPath(pharView, context) ?? undefined;
			if (pharClass) out.classFs = await this.materializeToFsPath(pharClass, context) ?? undefined;
			if (out.viewFs || out.classFs) return out;
		}

		return null;
	}

	async resolveToFiles(
		componentName: string,
		namespaces: DafNamespace[],
		searchRootFs: string,
		context: vscode.ExtensionContext
	): Promise<ResolvedComponentFiles | null> {
		// exact
		const exact = namespaces.find((n) => n.kind === "exact" && n.key === componentName) as
			| { kind: "exact"; key: string; valueFsNoExt: string }
			| undefined;

		if (exact) {
			const found = await this.resolveDirectCandidate(
				exact.valueFsNoExt + ".view.php",
				exact.valueFsNoExt + ".php",
				context
			);
			if (found) return found;
		}

		// wildcard direct candidate paths
		for (const ns of namespaces) {
			if (ns.kind !== "wildcard") continue;

			const base = ns.baseDirFs;
			const normalizedBase = base.replace(/\/+$/, "");

			const viewCandidate = isPharUri(base)
				? `${normalizedBase}/${componentName}.view.php`
				: path.join(base, `${componentName}.view.php`);

			const classCandidate = isPharUri(base)
				? `${normalizedBase}/${componentName}.php`
				: path.join(base, `${componentName}.php`);

			const found = await this.resolveDirectCandidate(viewCandidate, classCandidate, context);
			if (found) return found;
		}

		// fallback in local workspace tree
		const foundView = await vscode.workspace.findFiles(
			new vscode.RelativePattern(searchRootFs, `**/${componentName}.view.php`),
			"**/node_modules/**",
			25
		);

		const foundClass = await vscode.workspace.findFiles(
			new vscode.RelativePattern(searchRootFs, `**/${componentName}.php`),
			"**/node_modules/**",
			25
		);

		const out: ResolvedComponentFiles = {};
		if (foundView.length > 0) out.viewFs = foundView[0].fsPath;

		if (foundClass.length > 0) {
			const text = await this.readText(foundClass[0].fsPath);
			if (text && this.hasComponentSubclass(text)) {
				out.classFs = foundClass[0].fsPath;
			}
		}

		if (out.viewFs || out.classFs) return out;

		// lazy deep PHAR search (built only on first miss)
		return this.resolveFromPharIndex(componentName, namespaces, context);
	}

	async resolveTagToFiles(
		tagPathName: string,
		namespaces: DafNamespace[],
		searchRootFs: string,
		context: vscode.ExtensionContext
	): Promise<ResolvedComponentFiles | null> {
		const normalizedTag = normalizeTagPathName(tagPathName);
		if (!normalizedTag) return null;

		if (!normalizedTag.includes("\\")) {
			return this.resolveToFiles(normalizedTag, namespaces, searchRootFs, context);
		}

		const pathSuffix = normalizedTag.replace(/\\/g, "/");
		for (const ns of namespaces) {
			if (ns.kind !== "wildcard") continue;

			const base = ns.baseDirFs;
			const normalizedBase = base.replace(/\/+$/, "");
			const viewCandidate = isPharUri(base)
				? `${normalizedBase}/${pathSuffix}.view.php`
				: path.join(base, `${pathSuffix}.view.php`);
			const classCandidate = isPharUri(base)
				? `${normalizedBase}/${pathSuffix}.php`
				: path.join(base, `${pathSuffix}.php`);

			const found = await this.resolveDirectCandidate(viewCandidate, classCandidate, context);
			if (found) return found;
		}

		const foundView = await vscode.workspace.findFiles(
			new vscode.RelativePattern(searchRootFs, `**/${pathSuffix}.view.php`),
			"**/node_modules/**",
			25
		);

		const foundClass = await vscode.workspace.findFiles(
			new vscode.RelativePattern(searchRootFs, `**/${pathSuffix}.php`),
			"**/node_modules/**",
			25
		);

		const out: ResolvedComponentFiles = {};
		if (foundView.length > 0) out.viewFs = foundView[0].fsPath;

		if (foundClass.length > 0) {
			const text = await this.readText(foundClass[0].fsPath);
			if (text && this.hasComponentSubclass(text)) {
				out.classFs = foundClass[0].fsPath;
			}
		}

		if (out.viewFs || out.classFs) return out;

		return null;
	}

	async resolveToFileFs(
		componentName: string,
		namespaces: DafNamespace[],
		searchRootFs: string,
		context: vscode.ExtensionContext
	): Promise<string | null> {
		const found = await this.resolveToFiles(componentName, namespaces, searchRootFs, context);
		if (!found) return null;
		return found.viewFs ?? found.classFs ?? null;
	}

	async resolveTagToFileFs(
		tagPathName: string,
		namespaces: DafNamespace[],
		searchRootFs: string,
		context: vscode.ExtensionContext
	): Promise<string | null> {
		const found = await this.resolveTagToFiles(tagPathName, namespaces, searchRootFs, context);
		if (!found) return null;
		return found.viewFs ?? found.classFs ?? null;
	}
}
