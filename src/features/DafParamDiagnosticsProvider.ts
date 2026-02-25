import * as vscode from "vscode";

import { ComponentIndex } from "../components/ComponentIndex";
import { ComponentResolver } from "../components/ComponentResolver";
import { ComponentDocParser } from "../components/ComponentDocParser";
import { ComponentMeta } from "../components/ComponentMeta";

type ParamLookup = {
	name: string;
	params: Set<string>;
};

export class DafParamDiagnosticsProvider {
	private readonly collection = vscode.languages.createDiagnosticCollection("daf");
	private extensionContext: vscode.ExtensionContext | null = null;
	private readonly unknownParamCode = "daf.unknownParameter";

	constructor(
		private idx: ComponentIndex,
		private resolver: ComponentResolver,
		private docParser: ComponentDocParser
	) {}

	register(context: vscode.ExtensionContext) {
		this.extensionContext = context;
		const selector: vscode.DocumentSelector = [
			{ language: "php", scheme: "file" },
			{ language: "html", scheme: "file" },
		];

		const codeActionProvider: vscode.CodeActionProvider = {
			provideCodeActions: (doc, _range, codeActionContext) => {
				if (!this.isViewPhpDocument(doc)) return;

				const out: vscode.CodeAction[] = [];
				for (const d of codeActionContext.diagnostics) {
					const payload = (d as vscode.Diagnostic & { data?: { kind?: string; suggestion?: string } }).data;
					if (payload?.kind !== this.unknownParamCode) continue;
					const suggestion = payload.suggestion;
					if (!suggestion) continue;

					const fix = new vscode.CodeAction(`Change to '${suggestion}'`, vscode.CodeActionKind.QuickFix);
					fix.isPreferred = true;
					fix.diagnostics = [d];
					fix.edit = new vscode.WorkspaceEdit();
					fix.edit.replace(doc.uri, d.range, suggestion);
					out.push(fix);
				}
				return out;
			},
		};

		context.subscriptions.push(
			this.collection,
			vscode.languages.registerCodeActionsProvider(selector, codeActionProvider, {
				providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
			}),
			vscode.workspace.onDidOpenTextDocument((doc) => {
				void this.refreshDocument(doc);
			}),
			vscode.workspace.onDidChangeTextDocument((e) => {
				void this.refreshDocument(e.document);
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.collection.delete(doc.uri);
			}),
			vscode.window.onDidChangeVisibleTextEditors(() => {
				void this.refresh();
			})
		);

		void this.refresh();
	}

	async refresh() {
		for (const editor of vscode.window.visibleTextEditors) {
			await this.refreshDocument(editor.document);
		}
	}

	private async refreshDocument(doc: vscode.TextDocument) {
		if (!this.isViewPhpDocument(doc)) {
			this.collection.delete(doc.uri);
			return;
		}

		const diagnostics = await this.buildDiagnostics(doc);
		this.collection.set(doc.uri, diagnostics);
	}

	private async buildDiagnostics(doc: vscode.TextDocument): Promise<vscode.Diagnostic[]> {
		const out: vscode.Diagnostic[] = [];
		const text = doc.getText();

		// Opening DAF tag + attributes chunk.
		const tagRegex = /<\s*([A-Z][A-Za-z0-9_]*(?:\\[A-Za-z0-9_]+)*)\b([\s\S]*?)\/?>/g;
		const paramCache = new Map<string, ParamLookup | null>();

		let tagMatch: RegExpExecArray | null;
		while ((tagMatch = tagRegex.exec(text)) !== null) {
			const fullTagName = tagMatch[1];
			const attrsChunk = tagMatch[2] ?? "";

			const lookup = await this.getKnownParamsForTag(fullTagName, paramCache);
			if (!lookup) continue;

			// DAF params are uppercase attributes.
			const attrRegex = /\b([A-Z][A-Za-z0-9_]*)\s*=/g;
			let attrMatch: RegExpExecArray | null;
			while ((attrMatch = attrRegex.exec(attrsChunk)) !== null) {
				const attrName = attrMatch[1];
				if (lookup.params.has(attrName)) continue;

				const attrsStart = tagMatch.index + tagMatch[0].indexOf(attrsChunk);
				const attrAbsStart = attrsStart + attrMatch.index;
				const start = doc.positionAt(attrAbsStart);
				const end = doc.positionAt(attrAbsStart + attrName.length);
				const range = new vscode.Range(start, end);

				const suggestion = this.findClosestName(attrName, lookup.params);
				const msg = suggestion
					? `Unknown DAF parameter '${attrName}' for '${lookup.name}'. Did you mean '${suggestion}'?`
					: `Unknown DAF parameter '${attrName}' for '${lookup.name}'.`;

				const d = new vscode.Diagnostic(range, msg, vscode.DiagnosticSeverity.Warning);
				(d as vscode.Diagnostic & { data?: { kind?: string; suggestion?: string } }).data = {
					kind: this.unknownParamCode,
					suggestion,
				};
				out.push(d);
			}
		}

		return out;
	}

	private async getKnownParamsForTag(
		fullTagName: string,
		cache: Map<string, ParamLookup | null>
	): Promise<ParamLookup | null> {
		if (cache.has(fullTagName)) return cache.get(fullTagName) ?? null;

		const resolvedNameFromTag = this.idx.resolveNameFromTagPath(fullTagName);
		const shortName = fullTagName.split("\\").pop() ?? fullTagName;
		const name = resolvedNameFromTag ?? shortName;

		let meta: ComponentMeta | undefined = this.idx.getMeta(name);
		if (!meta) {
			const loaded = await this.tryLoadMeta(name, fullTagName);
			if (loaded) {
				meta = loaded;
				this.idx.setMeta(name, loaded);
				this.idx.rememberName(name);
			}
		}

		// Avoid noisy false positives when no explicit @daf-param docs exist.
		if (!meta?.params?.length) {
			cache.set(fullTagName, null);
			return null;
		}

		const params = new Set(meta.params.map((p) => p.name).filter(Boolean));
		const result: ParamLookup = { name, params };
		cache.set(fullTagName, result);
		return result;
	}

	private async tryLoadMeta(name: string, fullTagName: string): Promise<ComponentMeta | null> {
		const searchRoot = this.idx.getWorkspaceRootFs();
		const context = this.extensionContext;
		if (!searchRoot || !context) return null;

		let files = this.idx.getFiles(name);
		if (!files?.viewFile && !files?.classFile) {
			const resolved = await this.resolver.resolveTagToFiles(
				fullTagName,
				this.idx.getNamespaces(),
				searchRoot,
				context
			);
			if (resolved) {
				files = { viewFile: resolved.viewFs, classFile: resolved.classFs };
			}
		}

		const sourceForDocs = files?.classFile ?? files?.viewFile;
		if (!sourceForDocs) return null;

		const content = await this.readFileText(sourceForDocs);
		if (!content) return null;

		const meta = files?.classFile
			? (() => {
				const classTextMap = this.idx.getClassTexts();
				classTextMap.set(files.classFile!, content);
				return this.docParser.parseFromClassProperties(name, files.classFile!, classTextMap);
			})()
			: this.docParser.parseFromPhpContent(name, content);
		meta.sourceFile = sourceForDocs;
		meta.classFile = files?.classFile;
		meta.viewFile = files?.viewFile;
		return meta;
	}

	private async readFileText(fsPath: string): Promise<string | null> {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
			return Buffer.from(bytes).toString("utf8");
		} catch {
			return null;
		}
	}

	private findClosestName(input: string, candidates: Set<string>): string | undefined {
		let best: string | undefined;
		let bestDist = Number.POSITIVE_INFINITY;
		const lowerInput = input.toLowerCase();

		for (const c of candidates) {
			const dist = this.levenshtein(lowerInput, c.toLowerCase());
			if (dist < bestDist) {
				bestDist = dist;
				best = c;
			}
		}

		if (!best) return undefined;
		const threshold = Math.max(1, Math.floor(input.length * 0.35));
		return bestDist <= threshold ? best : undefined;
	}

	private levenshtein(a: string, b: string): number {
		const m = a.length;
		const n = b.length;
		if (m === 0) return n;
		if (n === 0) return m;

		const prev = new Array<number>(n + 1);
		const curr = new Array<number>(n + 1);
		for (let j = 0; j <= n; j++) prev[j] = j;

		for (let i = 1; i <= m; i++) {
			curr[0] = i;
			for (let j = 1; j <= n; j++) {
				const cost = a[i - 1] === b[j - 1] ? 0 : 1;
				curr[j] = Math.min(
					prev[j] + 1,
					curr[j - 1] + 1,
					prev[j - 1] + cost
				);
			}
			for (let j = 0; j <= n; j++) prev[j] = curr[j];
		}

		return prev[n];
	}

	private isViewPhpDocument(doc: vscode.TextDocument): boolean {
		return doc.fileName.toLowerCase().endsWith(".view.php");
	}
}
