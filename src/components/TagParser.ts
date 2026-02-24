import * as vscode from "vscode";

export type DafTagAtPosition = {
	fullName: string;
	shortName: string;
};

export type DafOpeningTagContext = {
	fullName: string;
	shortName: string;
	tagStart: number;
	tagEnd: number;
	nameStart: number;
	nameEnd: number;
	typedAttributePrefix: string;
	typedAttributePrefixStart: number;
	existingAttributes: Set<string>;
};

export type DafAttributeAtPosition = {
	fullName: string;
	shortName: string;
	attributeName: string;
};

export class TagParser {
	/**
	 * Returns the component tag name when cursor is over the name word in:
	 */
	getDafTagNameAtPosition(doc: vscode.TextDocument, pos: vscode.Position): string | null {
		return this.getDafTagAtPosition(doc, pos)?.shortName ?? null;
	}

	getDafTagAtPosition(doc: vscode.TextDocument, pos: vscode.Position): DafTagAtPosition | null {
		if (!doc.fileName.toLowerCase().endsWith(".view.php")) {
			return null;
		}

		const lineText = doc.lineAt(pos.line).text;
		const tagRegex = /<\s*\/?\s*([A-Z][A-Za-z0-9_]*(?:\\[A-Za-z0-9_]+)*)\b/g;
		let match: RegExpExecArray | null;

		while ((match = tagRegex.exec(lineText)) !== null) {
			const fullName = match[1];
			const fullStart = match.index + match[0].indexOf(fullName);
			const fullEnd = fullStart + fullName.length;

			if (pos.character < fullStart || pos.character >= fullEnd) {
				continue;
			}

			const lastSlash = fullName.lastIndexOf("\\");
			const shortName = lastSlash >= 0 ? fullName.slice(lastSlash + 1) : fullName;
			const shortStart = fullStart + (lastSlash >= 0 ? lastSlash + 1 : 0);
			const shortEnd = shortStart + shortName.length;

			// Hover/definition should activate only on the component-name segment.
			if (pos.character < shortStart || pos.character >= shortEnd) {
				return null;
			}

			return { fullName, shortName };
		}

		return null;
	}

	getDafOpeningTagContextAtPosition(
		doc: vscode.TextDocument,
		pos: vscode.Position
	): DafOpeningTagContext | null {
		if (!doc.fileName.toLowerCase().endsWith(".view.php")) {
			return null;
		}

		const lineText = doc.lineAt(pos.line).text;
		const beforeCursor = lineText.slice(0, pos.character);
		const tagStart = beforeCursor.lastIndexOf("<");
		if (tagStart === -1) return null;

		const tagEndMark = lineText.indexOf(">", tagStart);
		const tagEnd = tagEndMark >= 0 ? tagEndMark + 1 : lineText.length;
		if (pos.character > tagEnd) return null;

		const fromTagStart = lineText.slice(tagStart);
		const headMatch = fromTagStart.match(/^<\s*(\/?)\s*([A-Z][A-Za-z0-9_]*(?:\\[A-Za-z0-9_]+)*)\b/);
		if (!headMatch || headMatch[1] === "/") return null;

		const fullName = headMatch[2];
		const shortName = fullName.split("\\").pop() ?? fullName;
		const nameStart = tagStart + headMatch[0].indexOf(fullName);
		const nameEnd = nameStart + fullName.length;

		const attrsUntilCursor = lineText.slice(nameEnd, pos.character);
		const attrsWholeTag = lineText.slice(nameEnd, tagEnd);
		const existingAttributes = new Set<string>();
		const attrRegex = /\b([A-Za-z_][A-Za-z0-9_:-]*)\s*=/g;
		let attrMatch: RegExpExecArray | null;

		while ((attrMatch = attrRegex.exec(attrsWholeTag)) !== null) {
			existingAttributes.add(attrMatch[1]);
		}

		const prefixMatch = attrsUntilCursor.match(/(?:^|[\s<])([A-Za-z_][A-Za-z0-9_:-]*)?$/);
		const typedAttributePrefix = prefixMatch?.[1] ?? "";
		const typedAttributePrefixStart = pos.character - typedAttributePrefix.length;

		return {
			fullName,
			shortName,
			tagStart,
			tagEnd,
			nameStart,
			nameEnd,
			typedAttributePrefix,
			typedAttributePrefixStart,
			existingAttributes,
		};
	}

	getDafAttributeAtPosition(doc: vscode.TextDocument, pos: vscode.Position): DafAttributeAtPosition | null {
		const tagCtx = this.getDafOpeningTagContextAtPosition(doc, pos);
		if (!tagCtx) return null;

		const lineText = doc.lineAt(pos.line).text;
		const attrs = lineText.slice(tagCtx.nameEnd, tagCtx.tagEnd);
		const attrRegex = /\b([A-Za-z_][A-Za-z0-9_:-]*)\s*=/g;
		let attrMatch: RegExpExecArray | null;

		while ((attrMatch = attrRegex.exec(attrs)) !== null) {
			const attributeName = attrMatch[1];
			const attrStart = tagCtx.nameEnd + attrMatch.index;
			const attrEnd = attrStart + attributeName.length;
			if (pos.character >= attrStart && pos.character < attrEnd) {
				return {
					fullName: tagCtx.fullName,
					shortName: tagCtx.shortName,
					attributeName,
				};
			}
		}

		return null;
	}
}
