import * as vscode from "vscode";

import { ComponentIndex } from "../components/ComponentIndex";
import { ComponentResolver } from "../components/ComponentResolver";
import { TagParser } from "../components/TagParser";
import { ComponentDocParser } from "../components/ComponentDocParser";
import { ComponentMeta } from "../components/ComponentMeta";

export class DafHoverProvider {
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

		const provider: vscode.HoverProvider = {
			provideHover: async (doc, pos) => {
				const searchRoot = this.idx.getWorkspaceRootFs();
				if (!searchRoot) return null;

				const attr = this.tagParser.getDafAttributeAtPosition(doc, pos);
				if (attr) {
					const resolved = await this.resolveComponentMeta(attr.fullName, attr.shortName, searchRoot, context);
					if (!resolved) return null;
					const param = resolved.meta.params.find((p) => p.name === attr.attributeName);
					if (param) {
						return new vscode.Hover(this.renderParamMarkdown(resolved.name, param));
					}
				}

				const tag = this.tagParser.getDafTagAtPosition(doc, pos);
				if (!tag) return null;

				const resolved = await this.resolveComponentMeta(tag.fullName, tag.shortName, searchRoot, context);
				if (!resolved) return null;

				return new vscode.Hover(this.renderMarkdown(resolved.name, resolved.meta));
			},
		};

		context.subscriptions.push(vscode.languages.registerHoverProvider(selector, provider));
	}

	private async readFileText(fsPath: string): Promise<string | null> {
		try {
			const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
			return Buffer.from(bytes).toString("utf8");
		} catch {
			return null;
		}
	}
	private sanitizeUserMarkdown(raw: string): string {
		let s = String(raw ?? "");

		// Remove images entirely: ![alt](url)
		s = s.replace(/!\[[^\]]*]\(([^)]+)\)/g, "");

		// Sanitize markdown links: [text](url)
		// If url is unsafe, keep only the visible text.
		s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, url) => {
			const u = String(url).trim().toLowerCase();

			const isUnsafe =
				u.startsWith("command:") ||
				u.startsWith("vscode:") ||
				u.startsWith("file:") ||
				u.startsWith("javascript:");

			return isUnsafe ? String(text) : `[${text}](${url})`;
		});

		return s;
	}

	private async resolveComponentMeta(
		tagFullName: string,
		tagShortName: string,
		searchRoot: string,
		context: vscode.ExtensionContext
	): Promise<{ name: string; meta: ComponentMeta } | null> {
		const name = this.idx.resolveNameFromTagPath(tagFullName) ?? tagShortName;
		let files = this.idx.getFiles(name);
		if (!files?.viewFile && !files?.classFile) {
			const resolved = await this.resolver.resolveTagToFiles(
				tagFullName,
				this.idx.getNamespaces(),
				searchRoot,
				context
			);
			if (resolved) {
				files = { viewFile: resolved.viewFs, classFile: resolved.classFs };
				this.idx.rememberName(name);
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
		} else {
			meta.classFile = meta.classFile ?? files?.classFile;
			meta.viewFile = meta.viewFile ?? files?.viewFile;
			meta.sourceFile = meta.sourceFile ?? meta.classFile ?? meta.viewFile;
		}

		return { name, meta };
	}

	private renderParamMarkdown(componentName: string, param: ComponentMeta["params"][number]): vscode.MarkdownString {
		const md = new vscode.MarkdownString(undefined, true);
		md.isTrusted = true;
		md.supportHtml = false;

		const typeLabel = param.type || "mixed";
		const requirementLabel = param.required ? "Required" : "Optional";
		const defaultPart = this.renderDefaultValuePart(param);
		
		const codeLine = `(${requirementLabel}) ${typeLabel} ${componentName}::${param.name}${defaultPart}`;
		md.appendCodeblock(codeLine, 'csharp');
		md.appendMarkdown("\n\n");

		if (param.description) {
			md.appendMarkdown(this.sanitizeUserMarkdown(param.description));
		}

		return md;
	}
	private renderMarkdown(name: string, meta: ComponentMeta): vscode.MarkdownString {
		const md = new vscode.MarkdownString(undefined, true);
		md.isTrusted = false;
		md.supportHtml = false;

		md.appendCodeblock(`${name}`, 'java');

		if (meta.summary) {
			md.appendMarkdown("\n\n---\n\n");
			md.appendMarkdown(this.sanitizeUserMarkdown(meta.summary));
			md.appendMarkdown("\n\n");
		}


		const notes = meta.notes ?? [];
		if (notes.length) {
			md.appendMarkdown("**$(note) Notes**\n\n");
			for (const n of notes) {
				md.appendMarkdown("- ");
				md.appendMarkdown(this.sanitizeUserMarkdown(n));
				md.appendMarkdown("\n");
			}
			md.appendMarkdown("\n");
		}

		const params = meta.params ?? [];
		if (params.length) {
			for (const p of params) {
				const cd = this.renderDefaultValuePart(p);
				const cline = `[${p.required ? "Required" : "Optional"}] ${p.type} ${p.name}${cd};`;
				md.appendCodeblock(cline, 'csharp');

			}
			md.appendMarkdown("\n");
		} else if (!meta.summary) {
			md.appendMarkdown("_No documentation._\n\n");
		}


		const view = meta.viewFile;
		const cls = meta.classFile;
		if (view || cls || meta.sourceFile) {
			md.appendMarkdown("---\n\n");
			md.appendMarkdown("$(layout) ");
			if (cls) md.appendMarkdown(this.renderSourceLine("Go to class", cls));
			if (cls && view) md.appendMarkdown(" | ");
			if (view) md.appendMarkdown(this.renderSourceLine("Go to view", view));
			if (!view && !cls && meta.sourceFile) {
				md.appendMarkdown(this.renderSourceLine("Go to source", meta.sourceFile));
			}
		}

		return md;
	}
	

	private renderSourceLine(label: string, sourceFile: string): string {
		const uri = vscode.Uri.file(sourceFile).toString();
		return `[${this.escapeMarkdownInlineCode(label)}](${uri}) \t`;
	}

	private escapeMarkdownInlineCode(text: string): string {
		return String(text).replace(/`/g, "\\`");
	}

	private renderDefaultValuePart(param: ComponentMeta["params"][number]): string {
		if (param.defaultValue === undefined) return "";

		const raw = String(param.defaultValue).trim();
		if (!raw) return ` = ${raw}`;

		if (param.type === "string" && this.isQuotedPhpString(raw)) {
			return ` = ${raw}`;
		}

		return ` = ${raw}`;
	}

	private isQuotedPhpString(value: string): boolean {
		if (value.length < 2) return false;
		const first = value[0];
		const last = value[value.length - 1];
		return (first === `"` && last === `"`) || (first === `'` && last === `'`);
	}
}
