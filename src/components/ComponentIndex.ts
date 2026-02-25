import { DafNamespace } from "../namespaces/DafNamespace";
import { WorkspaceLayout } from "../core/WorkspaceLayout";
import { FsGateway } from "../infra/FsGateway";
import { PharGateway } from "../infra/PharGateway";
import { NamespaceProvider } from "../namespaces/NamespaceProvider";
import { ComponentDocParser } from "./ComponentDocParser";
import { ComponentMeta } from "./ComponentMeta";
import { findComponentClassFiles } from "./PhpClassHierarchy";

import * as vscode from "vscode";
import * as path from "path";

function isPharUri(p: string): boolean {
	return p.startsWith("phar://");
}

function isUppercaseComponentName(name: string): boolean {
	return /^[A-Z][A-Za-z0-9_]*$/.test(name);
}

function normalizePhpTypeName(typeName: string): string {
	return typeName.replace(/^\\+/, "").trim();
}

function normalizeTagPathName(name: string): string {
	return name.replace(/^\\+|\\+$/g, "").trim();
}

function componentNameFromViewFile(baseName: string): string | null {
	if (!baseName.endsWith(".view.php")) return null;
	const name = baseName.slice(0, -".view.php".length);
	return isUppercaseComponentName(name) ? name : null;
}

function componentNameFromPhpFile(baseName: string): string | null {
	if (!baseName.endsWith(".php") || baseName.endsWith(".view.php")) return null;
	const name = baseName.slice(0, -".php".length);
	return isUppercaseComponentName(name) ? name : null;
}

export type ComponentFiles = {
	viewFile?: string;
	classFile?: string;
};

export type WorkspaceWatcher = {
	kind: "appPhp" | "vendorPhp" | "vendorPhar";
	watcher: vscode.FileSystemWatcher;
};

export type WorkspaceFileEvent = {
	kind: WorkspaceWatcher["kind"];
	type: "create" | "change" | "delete";
	fsPath: string;
};

export class ComponentIndex {
	private appBaseFs: string | null = null;
	private workspaceRootFs: string | null = null;
	private namespaces: DafNamespace[] = [];
	private names = new Set<string>();
	private meta = new Map<string, ComponentMeta>();
	private filesByName = new Map<string, ComponentFiles>();
	private classTextByFile = new Map<string, string>();
	private componentClassFiles = new Set<string>();
	private fileToName = new Map<string, string>();

	constructor(
		private layout: WorkspaceLayout,
		private fs: FsGateway,
		private phar: PharGateway,
		private nsProvider: NamespaceProvider,
		private docParser: ComponentDocParser
	) {}

	async refresh(context: vscode.ExtensionContext): Promise<void> {
		const appBaseFs = this.layout.getAppBaseFsPath();
		const workspaceRootFs = this.layout.getWorkspaceRootFsPath();
		if (!appBaseFs || !workspaceRootFs) return;

		const newNamespaces: DafNamespace[] = [
			...this.nsProvider.getFromSettings(appBaseFs),
			...(await this.nsProvider.getHardcoded()),
		];

		const newNames = new Set<string>();
		const newMeta = new Map<string, ComponentMeta>();
		const newFilesByName = new Map<string, ComponentFiles>();
		const textCache = new Map<string, string | null>();

		// Keep exact keys available immediately.
		for (const ns of newNamespaces) {
			if (ns.kind === "exact" && isUppercaseComponentName(ns.key)) {
				newNames.add(ns.key);
			}
		}

		const scanRoots = new Set<string>();
		scanRoots.add(appBaseFs);
		scanRoots.add(path.join(workspaceRootFs, "vendor"));

		for (const ns of newNamespaces) {
			if (ns.kind === "wildcard") {
				scanRoots.add(ns.baseDirFs);
			}
		}

		for (const ns of newNamespaces) {
			if (ns.kind !== "exact") continue;
			await this.tryAddExactNamespaceComponent(ns, context, newNames, newMeta, newFilesByName, textCache);
		}

		const allPhpFiles: string[] = [];
		for (const root of scanRoots) {
			if (isPharUri(root)) {
				const pharFiles = await this.phar.listPhpFilesUnder(root);
				allPhpFiles.push(...pharFiles);
				continue;
			}

			if (!(await this.fs.existsFs(root))) continue;

			const files = await this.fs.findPhpFilesUnder(root, 20000);
			allPhpFiles.push(...files);
		}

		const componentClassFiles = await this.buildComponentClassFiles(allPhpFiles, textCache);
		for (const fullPath of allPhpFiles) {
			await this.consumePhpPath(
				fullPath,
				context,
				newNames,
				newMeta,
				newFilesByName,
				textCache,
				componentClassFiles
			);
		}

		await this.rebuildMetaMap(newMeta, newFilesByName, this.buildClassTextIndex(textCache), textCache);

		this.appBaseFs = appBaseFs;
		this.workspaceRootFs = workspaceRootFs;
		this.namespaces = newNamespaces;
		this.names = newNames;
		this.meta = newMeta;
		this.filesByName = newFilesByName;
		this.componentClassFiles = componentClassFiles;
		this.classTextByFile = this.buildClassTextIndex(textCache);
		this.fileToName = this.buildFileToNameIndex(newFilesByName);
	}

	private async tryAddExactNamespaceComponent(
		ns: Extract<DafNamespace, { kind: "exact" }>,
		context: vscode.ExtensionContext,
		newNames: Set<string>,
		newMeta: Map<string, ComponentMeta>,
		newFilesByName: Map<string, ComponentFiles>,
		textCache: Map<string, string | null>
	): Promise<void> {
		const viewCandidate = `${ns.valueFsNoExt}.view.php`;
		const classCandidate = `${ns.valueFsNoExt}.php`;

		if (await this.existsAny(viewCandidate)) {
			await this.consumePhpPath(viewCandidate, context, newNames, newMeta, newFilesByName, textCache);
		}

		if (await this.existsAny(classCandidate)) {
			await this.consumePhpPath(classCandidate, context, newNames, newMeta, newFilesByName, textCache);
		}
	}

	private async consumePhpPath(
		filePath: string,
		context: vscode.ExtensionContext,
		newNames: Set<string>,
		newMeta: Map<string, ComponentMeta>,
		newFilesByName: Map<string, ComponentFiles>,
		textCache: Map<string, string | null>,
		componentClassFiles?: Set<string>
	): Promise<void> {
		const baseName = path.basename(filePath);
		const viewName = componentNameFromViewFile(baseName);
		if (viewName) {
			const materialized = await this.materializeToFsPath(filePath, context);
			newNames.add(viewName);
			const files = newFilesByName.get(viewName) ?? {};
			if (!files.viewFile) files.viewFile = materialized ?? filePath;
			newFilesByName.set(viewName, files);
			this.patchMetaPaths(viewName, newMeta, files);
			return;
		}

		const className = componentNameFromPhpFile(baseName);
		if (!className) return;

		const text = await this.readFileText(filePath, textCache);
		if (!text) return;
		const isComponent = componentClassFiles ? componentClassFiles.has(filePath) : this.hasComponentSubclass(text);
		if (!isComponent) return;

		newNames.add(className);

		const files = newFilesByName.get(className) ?? {};
		const materialized = await this.materializeToFsPath(filePath, context);
		if (!files.classFile) files.classFile = materialized ?? filePath;
		newFilesByName.set(className, files);

		this.patchMetaPaths(className, newMeta, files);

	}

	private async buildComponentClassFiles(
		filePaths: string[],
		textCache: Map<string, string | null>
	): Promise<Set<string>> {
		const entries: Array<{ filePath: string; text: string }> = [];

		for (const filePath of filePaths) {
			if (!filePath.endsWith(".php") || filePath.endsWith(".view.php")) {
				continue;
			}

			const text = await this.readFileText(filePath, textCache);
			if (!text) {
				continue;
			}

			entries.push({ filePath, text });
		}

		return findComponentClassFiles(entries);
	}

	private buildClassTextIndex(textCache: Map<string, string | null>): Map<string, string> {
		const out = new Map<string, string>();
		for (const [filePath, text] of textCache.entries()) {
			if (!text) continue;
			if (!filePath.endsWith(".php") || filePath.endsWith(".view.php")) continue;
			out.set(filePath, text);
		}
		return out;
	}

	private buildFileToNameIndex(byName: Map<string, ComponentFiles>): Map<string, string> {
		const out = new Map<string, string>();
		for (const [name, files] of byName.entries()) {
			if (files.classFile) out.set(files.classFile, name);
			if (files.viewFile) out.set(files.viewFile, name);
		}
		return out;
	}

	private isPhpFile(fsPath: string): boolean {
		return fsPath.toLowerCase().endsWith(".php");
	}

	private isClassPhpFile(fsPath: string): boolean {
		return this.isPhpFile(fsPath) && !fsPath.toLowerCase().endsWith(".view.php");
	}

	private isExactNamespaceName(name: string): boolean {
		return this.namespaces.some((ns) => ns.kind === "exact" && ns.key === name);
	}

	private syncNameAndMeta(name: string): void {
		const files = this.filesByName.get(name);
		if (files) {
			this.names.add(name);
			const existing = this.meta.get(name);
			if (existing) {
				existing.classFile = files.classFile;
				existing.viewFile = files.viewFile;
				existing.sourceFile = files.classFile ?? files.viewFile;
			}
			return;
		}

		if (this.isExactNamespaceName(name)) {
			this.names.add(name);
			return;
		}

		this.names.delete(name);
		this.meta.delete(name);
	}

	private removeContributionBySourcePath(fsPath: string): void {
		const oldName = this.fileToName.get(fsPath);
		if (!oldName) return;

		const files = this.filesByName.get(oldName);
		if (files) {
			if (files.classFile === fsPath) {
				delete files.classFile;
			}
			if (files.viewFile === fsPath) {
				delete files.viewFile;
			}
			if (!files.classFile && !files.viewFile) {
				this.filesByName.delete(oldName);
			} else {
				this.filesByName.set(oldName, files);
			}
		}

		this.fileToName.delete(fsPath);
		this.syncNameAndMeta(oldName);
	}

	private recomputeComponentClassFiles(): Set<string> {
		const entries = Array.from(this.classTextByFile.entries()).map(([filePath, text]) => ({ filePath, text }));
		return findComponentClassFiles(entries);
	}

	private getChangedComponentClassFiles(next: Set<string>): Set<string> {
		const changed = new Set<string>();
		for (const oldPath of this.componentClassFiles) {
			if (!next.has(oldPath)) changed.add(oldPath);
		}
		for (const newPath of next) {
			if (!this.componentClassFiles.has(newPath)) changed.add(newPath);
		}
		return changed;
	}

	private async upsertContributionBySourcePath(
		fsPath: string,
		context: vscode.ExtensionContext
	): Promise<void> {
		const baseName = path.basename(fsPath);
		const viewName = componentNameFromViewFile(baseName);
		if (viewName) {
			const files = this.filesByName.get(viewName) ?? {};
			const materialized = await this.materializeToFsPath(fsPath, context);
			files.viewFile = materialized ?? fsPath;
			this.filesByName.set(viewName, files);
			this.fileToName.set(files.viewFile, viewName);
			this.fileToName.set(fsPath, viewName);
			this.syncNameAndMeta(viewName);
			return;
		}

		const className = componentNameFromPhpFile(baseName);
		if (!className) return;
		if (!this.componentClassFiles.has(fsPath)) return;

		const files = this.filesByName.get(className) ?? {};
		const materialized = await this.materializeToFsPath(fsPath, context);
		files.classFile = materialized ?? fsPath;
		this.filesByName.set(className, files);
		this.fileToName.set(files.classFile, className);
		this.fileToName.set(fsPath, className);
		this.syncNameAndMeta(className);
	}

	private async applyPhpFileEvent(
		event: WorkspaceFileEvent,
		context: vscode.ExtensionContext
	): Promise<void> {
		const fsPath = event.fsPath;
		if (!this.isPhpFile(fsPath)) return;

		const wasClassCandidate =
			this.classTextByFile.has(fsPath) || this.isClassPhpFile(fsPath) || this.componentClassFiles.has(fsPath);

		this.removeContributionBySourcePath(fsPath);

		if (event.type === "delete") {
			this.classTextByFile.delete(fsPath);
		} else if (this.isClassPhpFile(fsPath)) {
			const text = await this.readFsFileText(fsPath);
			if (text) {
				this.classTextByFile.set(fsPath, text);
			} else {
				this.classTextByFile.delete(fsPath);
			}
		}

		const affectedPaths = new Set<string>([fsPath]);
		if (wasClassCandidate) {
			const nextComponentClassFiles = this.recomputeComponentClassFiles();
			for (const p of this.getChangedComponentClassFiles(nextComponentClassFiles)) {
				affectedPaths.add(p);
			}
			this.componentClassFiles = nextComponentClassFiles;
		}

		for (const p of affectedPaths) {
			this.removeContributionBySourcePath(p);
			if (!(await this.fs.existsFs(p))) continue;
			await this.upsertContributionBySourcePath(p, context);
		}

		await this.rebuildMetaMap(this.meta, this.filesByName, this.classTextByFile);
	}

	async applyWorkspaceFileEvents(
		events: WorkspaceFileEvent[],
		context: vscode.ExtensionContext
	): Promise<void> {
		let needsFullRefresh = false;
		for (const event of events) {
			if (event.kind === "vendorPhar") {
				needsFullRefresh = true;
				continue;
			}
			await this.applyPhpFileEvent(event, context);
		}

		if (needsFullRefresh) {
			await this.refresh(context);
		}
	}

	private patchMetaPaths(name: string, newMeta: Map<string, ComponentMeta>, files: ComponentFiles): void {
		const existing = newMeta.get(name);
		if (!existing) return;
		existing.classFile = files.classFile;
		existing.viewFile = files.viewFile;
		if (!existing.sourceFile) {
			existing.sourceFile = files.classFile ?? files.viewFile;
		}
	}

	private async rebuildMetaMap(
		targetMeta: Map<string, ComponentMeta>,
		filesByName: Map<string, ComponentFiles>,
		classTextByFile: Map<string, string>,
		textCache?: Map<string, string | null>
	): Promise<void> {
		targetMeta.clear();

		for (const [name, files] of filesByName.entries()) {
			let m: ComponentMeta;
			if (files.classFile) {
				const classTextMap = await this.ensureClassTextForPath(files.classFile, classTextByFile, textCache);
				m = this.docParser.parseFromClassProperties(name, files.classFile, classTextMap);
			} else if (files.viewFile) {
				const viewText = await this.readAnyFileText(files.viewFile, textCache);
				m = this.docParser.parseFromPhpContent(name, viewText ?? "");
			} else {
				m = { name, params: [] };
			}

			m.classFile = files.classFile;
			m.viewFile = files.viewFile;
			m.sourceFile = files.classFile ?? files.viewFile;
			targetMeta.set(name, m);
		}
	}

	private async ensureClassTextForPath(
		classFilePath: string,
		classTextByFile: Map<string, string>,
		textCache?: Map<string, string | null>
	): Promise<Map<string, string>> {
		if (classTextByFile.has(classFilePath)) {
			return classTextByFile;
		}

		const classText = await this.readAnyFileText(classFilePath, textCache);
		if (!classText) {
			return classTextByFile;
		}

		const merged = new Map(classTextByFile);
		merged.set(classFilePath, classText);
		return merged;
	}

	private async readAnyFileText(
		filePath: string,
		cache?: Map<string, string | null>
	): Promise<string | null> {
		if (cache?.has(filePath)) {
			return cache.get(filePath) ?? null;
		}

		let text: string | null;
		if (isPharUri(filePath)) {
			text = await this.phar.readPharUriText(filePath);
		} else {
			text = await this.readFsFileText(filePath);
		}

		if (cache) {
			cache.set(filePath, text);
		}

		return text;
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

	private async existsAny(p: string): Promise<boolean> {
		if (isPharUri(p)) return this.phar.existsPharUri(p);
		return this.fs.existsFs(p);
	}

	private async materializeToFsPath(p: string, context: vscode.ExtensionContext): Promise<string | null> {
		if (!isPharUri(p)) return p;
		return this.phar.extractFileToCache(p, context);
	}

	private async readFileText(filePath: string, cache: Map<string, string | null>): Promise<string | null> {
		if (cache.has(filePath)) return cache.get(filePath) ?? null;

		let text: string | null;
		if (isPharUri(filePath)) {
			text = await this.phar.readPharUriText(filePath);
		} else {
			text = await this.readFsFileText(filePath);
		}

		cache.set(filePath, text);
		return text;
	}

	private async readFsFileText(fsPath: string): Promise<string | null> {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
			return Buffer.from(bytes).toString("utf8");
		} catch {
			return null;
		}
	}

	hasName(name: string): boolean {
		return this.names.has(name);
	}
	resolveNameFromTagPath(tagPathName: string): string | null {
		const normalized = normalizeTagPathName(tagPathName);
		if (!normalized) return null;

		if (!normalized.includes("\\")) {
			return this.names.has(normalized) ? normalized : null;
		}

		const shortName = normalized.split("\\").pop() ?? "";
		if (!shortName || !this.names.has(shortName)) return null;

		const files = this.filesByName.get(shortName);
		if (!files?.viewFile && !files?.classFile) return null;

		const suffix = normalized.replace(/\\/g, "/").toLowerCase();
		const matchesSuffix = (filePath?: string): boolean => {
			if (!filePath) return false;
			const normalizedPath = filePath.replace(/\\/g, "/").toLowerCase();
			return (
				normalizedPath.endsWith(`/${suffix}.view.php`) ||
				normalizedPath.endsWith(`/${suffix}.php`)
			);
		};

		if (matchesSuffix(files.viewFile) || matchesSuffix(files.classFile)) {
			return shortName;
		}

		return null;
	}
	getMeta(name: string): ComponentMeta | undefined {
		return this.meta.get(name);
	}
	setMeta(name: string, meta: ComponentMeta) {
		this.meta.set(name, meta);
	}
	rememberName(name: string) {
		if (name) this.names.add(name);
	}

	getAppBaseFs(): string | null {
		return this.appBaseFs;
	}
	getWorkspaceRootFs(): string | null {
		return this.workspaceRootFs;
	}
	getNamespaces(): DafNamespace[] {
		return this.namespaces;
	}
	getAllNames(): string[] {
		return Array.from(this.names).sort((a, b) => a.localeCompare(b));
	}
	getFiles(name: string): ComponentFiles | undefined {
		return this.filesByName.get(name);
	}
	getClassTexts(): Map<string, string> {
		return new Map(this.classTextByFile);
	}

	createWorkspaceWatchers(): WorkspaceWatcher[] {
		const ws = this.workspaceRootFs;
		const appName = this.layout.getWorkspaceFolderName();
		if (!ws || !appName) return [];

		return [
			{
				kind: "appPhp",
				watcher: vscode.workspace.createFileSystemWatcher(
					new vscode.RelativePattern(ws, `${appName}/**/*.php`)
				),
			},
			{
				kind: "vendorPhp",
				watcher: vscode.workspace.createFileSystemWatcher(
					new vscode.RelativePattern(ws, "vendor/**/*.php")
				),
			},
			{
				kind: "vendorPhar",
				watcher: vscode.workspace.createFileSystemWatcher(
					new vscode.RelativePattern(ws, "vendor/**/*.phar")
				),
			},
		];
	}
}
