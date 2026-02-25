import * as vscode from "vscode";
import { ComponentIndex } from "../components/ComponentIndex";
import { ComponentMeta } from "../components/ComponentMeta";
import { ComponentDocParser } from "../components/ComponentDocParser";
import { ComponentResolver } from "../components/ComponentResolver";
import { TagParser } from "../components/TagParser";

export class DafLanguageFeatures {
	constructor(
		private idx: ComponentIndex,
		private resolver: ComponentResolver,
		private tagParser: TagParser,
		private docParser: ComponentDocParser
	) {}

	register(context: vscode.ExtensionContext) {
		const selector: vscode.DocumentSelector = [
			{ language: "php", scheme: "file" },
			{ language: "html", scheme: "file" },
		];

		const completionProvider: vscode.CompletionItemProvider = {
			provideCompletionItems: async (doc, pos) => {
				if (!["php", "html"].includes(doc.languageId) || !this.isViewPhpDocument(doc)) return;

				const linePrefix = doc.lineAt(pos).text.slice(0, pos.character);
				const tagNameMatch = linePrefix.match(/<([A-Za-z0-9_]*)$/);
				if (tagNameMatch) {
					const typed = (tagNameMatch[1] ?? "").trim();
					const items: vscode.CompletionItem[] = [];

					for (const name of this.idx.getAllNames()) {
						if (typed && !name.toLowerCase().startsWith(typed.toLowerCase())) continue;

						const it = new vscode.CompletionItem(name, vscode.CompletionItemKind.Class);
						it.detail = "DAF Component";
						it.insertText = name;
						items.push(it);
					}
					return items;
				}

				const searchRoot = this.idx.getWorkspaceRootFs();
				if (!searchRoot) return;

				const tagCtx = this.tagParser.getDafOpeningTagContextAtPosition(doc, pos);
				if (!tagCtx) return;

				const resolved = await this.resolveComponentMeta(tagCtx.fullName, tagCtx.shortName, searchRoot, context);
				if (!resolved || !resolved.meta.params?.length) return;

				const typedPrefix = tagCtx.typedAttributePrefix;
				const replaceStart = new vscode.Position(pos.line, tagCtx.typedAttributePrefixStart);
				const replaceRange = new vscode.Range(replaceStart, pos);
				const items: vscode.CompletionItem[] = [];

				for (const p of resolved.meta.params) {
					if (tagCtx.existingAttributes.has(p.name)) continue;
					if (typedPrefix && !p.name.toLowerCase().startsWith(typedPrefix.toLowerCase())) continue;

					const it = new vscode.CompletionItem(p.name, vscode.CompletionItemKind.Property);
					it.detail = `DAF Param - ${p.type || "mixed"} ${p.required ? "(required)" : "(optional)"}`;
					it.insertText = new vscode.SnippetString(`${p.name}="$1"`);
					it.range = replaceRange;
					it.filterText = p.name;
					const priority = p.required ? "0" : "1";
					it.sortText = `${priority}_${p.name.toLowerCase()}`;
					it.preselect = p.required;
					if (p.description) {
						const md = new vscode.MarkdownString();
						md.appendMarkdown(p.description);
						it.documentation = md;
					}
					items.push(it);
				}

				return items;
			},
		};

		const definitionProvider: vscode.DefinitionProvider = {
			provideDefinition: async (doc, pos) => {
				const searchRoot = this.idx.getWorkspaceRootFs();
				if (!searchRoot) return null;

				const tag = this.tagParser.getDafTagAtPosition(doc, pos);
				if (!tag) return null;

				const name = this.idx.resolveNameFromTagPath(tag.fullName) ?? tag.shortName;

				let targetFs = this.idx.getFiles(name)?.viewFile ?? this.idx.getFiles(name)?.classFile ?? null;
				if (!targetFs) {
					const files = await this.resolver.resolveTagToFiles(
						tag.fullName,
						this.idx.getNamespaces(),
						searchRoot,
						context
					);
					targetFs = files?.viewFs ?? files?.classFs ?? null;
				}

				if (!targetFs) {
					targetFs = await this.resolver.resolveTagToFileFs(
						tag.fullName,
						this.idx.getNamespaces(),
						searchRoot,
						context
					);
				}

				if (!targetFs) return null;

				return new vscode.Location(vscode.Uri.file(targetFs), new vscode.Position(0, 0));
			},
		};

		context.subscriptions.push(
			vscode.languages.registerCompletionItemProvider(selector, completionProvider, "<", " "),
			vscode.languages.registerDefinitionProvider(selector, definitionProvider)
		);

		context.subscriptions.push(
			vscode.workspace.onDidChangeTextDocument((e) => {
				const editor = vscode.window.activeTextEditor;
				if (!editor) return;
				if (editor.document.uri.toString() !== e.document.uri.toString()) return;
				if (!this.isViewPhpDocument(e.document)) return;
				if (e.contentChanges.length !== 1) return;

				const change = e.contentChanges[0];
				if (change.rangeLength !== 0 || change.text !== " ") return;

				const posAfterSpace = change.range.start.translate(0, 1);
				const tagCtx = this.tagParser.getDafOpeningTagContextAtPosition(e.document, posAfterSpace);
				if (!tagCtx) return;

				void vscode.commands.executeCommand("editor.action.triggerSuggest");
			})
		);
	}

	private isViewPhpDocument(doc: vscode.TextDocument): boolean {
		return doc.fileName.toLowerCase().endsWith(".view.php");
	}

	private async readFileText(fsPath: string): Promise<string | null> {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
			return Buffer.from(bytes).toString("utf8");
		} catch {
			return null;
		}
	}

	private async resolveComponentMeta(
		tagFullName: string,
		tagShortName: string,
		searchRoot: string,
		context: vscode.ExtensionContext
	): Promise<{ name: string; meta: ComponentMeta } | null> {
		const resolvedNameFromTag = this.idx.resolveNameFromTagPath(tagFullName);
		const name = resolvedNameFromTag ?? tagShortName;

		let files = this.idx.getFiles(name);
		if (!files?.viewFile && !files?.classFile) {
			const resolvedFiles = await this.resolver.resolveTagToFiles(
				tagFullName,
				this.idx.getNamespaces(),
				searchRoot,
				context
			);
			if (resolvedFiles) {
				files = { viewFile: resolvedFiles.viewFs, classFile: resolvedFiles.classFs };
			}
		}

		let meta = this.idx.getMeta(name);
		if (!meta) {
			const sourceForDocs = files?.classFile ?? files?.viewFile;
			if (!sourceForDocs) return null;
			const text = await this.readFileText(sourceForDocs);
			if (!text) return null;

			if (files?.classFile) {
				const classTextMap = this.idx.getClassTexts();
				classTextMap.set(files.classFile, text);
				meta = this.docParser.parseFromClassProperties(
					name,
					files.classFile,
					classTextMap
				);
			} else {
				meta = this.docParser.parseFromPhpContent(name, text);
			}
			meta.sourceFile = sourceForDocs;
			meta.classFile = files?.classFile;
			meta.viewFile = files?.viewFile;
			this.idx.setMeta(name, meta);
			this.idx.rememberName(name);
		}

		return { name, meta };
	}
}
