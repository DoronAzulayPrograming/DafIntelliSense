import * as vscode from "vscode";
import { ComponentIndex } from "../components/ComponentIndex";

const tokenTypes = ["dafComponent"] as const;
const legend = new vscode.SemanticTokensLegend(tokenTypes as unknown as string[]);
const dafComponentTokenType = tokenTypes.indexOf("dafComponent");

export class DafSemanticTokensProvider implements vscode.DocumentSemanticTokensProvider {
	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeSemanticTokens: vscode.Event<void> = this.onDidChangeEmitter.event;

	constructor(private idx: ComponentIndex) {}

	register(context: vscode.ExtensionContext) {
		const selector: vscode.DocumentSelector = [
			{ language: "php", scheme: "file" },
			{ language: "html", scheme: "file" },
		];

		context.subscriptions.push(
			this.onDidChangeEmitter,
			vscode.languages.registerDocumentSemanticTokensProvider(selector, this, legend)
		);
	}

	refresh() {
		this.onDidChangeEmitter.fire();
	}

	provideDocumentSemanticTokens(
		document: vscode.TextDocument
	): vscode.ProviderResult<vscode.SemanticTokens> {
		if (!document.fileName.toLowerCase().endsWith(".view.php")) {
			return new vscode.SemanticTokensBuilder(legend).build();
		}

		const builder = new vscode.SemanticTokensBuilder(legend);

		for (let line = 0; line < document.lineCount; line++) {
			const text = document.lineAt(line).text;
			const tagRegex = /<\s*\/?\s*([A-Z][A-Za-z0-9_]*(?:\\[A-Za-z0-9_]+)*)\b/g;
			let match: RegExpExecArray | null;

			while ((match = tagRegex.exec(text)) !== null) {
				const rawName = match[1];
				const name = this.idx.resolveNameFromTagPath(rawName);
				if (!name) {
					continue;
				}

				const fullStart = match.index + match[0].indexOf(rawName);
				const shortOffset = rawName.lastIndexOf("\\") + 1;
				const start = fullStart + Math.max(shortOffset, 0);
				builder.push(line, start, name.length, dafComponentTokenType, 0);
			}
		}

		return builder.build();
	}
}
