import * as vscode from "vscode";
import { ComponentIndex } from "../components/ComponentIndex";

export class DafTagDecorationProvider {
	private decorationType: vscode.TextEditorDecorationType;
	private namespaceDecorationType: vscode.TextEditorDecorationType;

	constructor(private idx: ComponentIndex) {
		this.decorationType = this.createDecorationType();
		this.namespaceDecorationType = this.createNamespaceDecorationType();
	}

	register(context: vscode.ExtensionContext) {
		context.subscriptions.push(
			this.decorationType,
			this.namespaceDecorationType,
			vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
			vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
			vscode.workspace.onDidChangeTextDocument((e) => this.refreshDocument(e.document)),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (!e.affectsConfiguration("daf.tagNameColor")) {
					return;
				}

				this.decorationType.dispose();
				this.namespaceDecorationType.dispose();
				this.decorationType = this.createDecorationType();
				this.namespaceDecorationType = this.createNamespaceDecorationType();
				context.subscriptions.push(this.decorationType);
				context.subscriptions.push(this.namespaceDecorationType);
				this.refresh();
			})
		);

		this.refresh();
	}

	refresh() {
		for (const editor of vscode.window.visibleTextEditors) {
			this.applyToEditor(editor);
		}
	}

	private refreshDocument(doc: vscode.TextDocument) {
		for (const editor of vscode.window.visibleTextEditors) {
			if (editor.document.uri.toString() === doc.uri.toString()) {
				this.applyToEditor(editor);
			}
		}
	}

	private applyToEditor(editor: vscode.TextEditor) {
		const doc = editor.document;
		if (!this.isViewPhpDocument(doc)) {
			editor.setDecorations(this.decorationType, []);
			editor.setDecorations(this.namespaceDecorationType, []);
			return;
		}

		const ranges: vscode.Range[] = [];
		const namespaceRanges: vscode.Range[] = [];
		const tagRegex = /<\s*\/?\s*([A-Z][A-Za-z0-9_]*(?:\\[A-Za-z0-9_]+)*)\b/g;

		for (let line = 0; line < doc.lineCount; line++) {
			const text = doc.lineAt(line).text;
			let match: RegExpExecArray | null;
			while ((match = tagRegex.exec(text)) !== null) {
				const rawName = match[1];
				const resolvedName = this.idx.resolveNameFromTagPath(rawName);
				if (!resolvedName) {
					continue;
				}

				const fullStartChar = match.index + match[0].indexOf(rawName);
				const shortOffset = rawName.lastIndexOf("\\") + 1;
				if (shortOffset > 0) {
					const nsStart = new vscode.Position(line, fullStartChar);
					const nsEnd = new vscode.Position(line, fullStartChar + shortOffset);
					namespaceRanges.push(new vscode.Range(nsStart, nsEnd));
				}
				const startChar = fullStartChar + Math.max(shortOffset, 0);
				const start = new vscode.Position(line, startChar);
				const end = new vscode.Position(line, startChar + resolvedName.length);
				ranges.push(new vscode.Range(start, end));
			}
		}

		editor.setDecorations(this.decorationType, ranges);
		editor.setDecorations(this.namespaceDecorationType, namespaceRanges);
	}

	private isViewPhpDocument(doc: vscode.TextDocument): boolean {
		return doc.fileName.toLowerCase().endsWith(".view.php");
	}

	private createDecorationType(): vscode.TextEditorDecorationType {
		const configured = vscode.workspace.getConfiguration("daf").get<string>("tagNameColor");
		const color = configured?.trim() || "#4ec9b0";
		return vscode.window.createTextEditorDecorationType({
			color,
			rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
		});
	}

	private createNamespaceDecorationType(): vscode.TextEditorDecorationType {
		return vscode.window.createTextEditorDecorationType({
			color: "#FAFAFA",
			rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
		});
	}
}
