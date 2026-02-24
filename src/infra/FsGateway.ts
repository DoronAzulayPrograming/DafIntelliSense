import * as vscode from "vscode";

export class FsGateway {
	async existsFs(p: string): Promise<boolean> {
		try {
			await vscode.workspace.fs.stat(vscode.Uri.file(p));
			return true;
		} catch {
			return false;
		}
	}

	async findPhpFilesUnder(rootFs: string, max: number): Promise<string[]> {
		const uris = await vscode.workspace.findFiles(
			new vscode.RelativePattern(rootFs, "**/*.php"),
			"**/node_modules/**",
			max
		);
		return uris.map((u) => u.fsPath);
	}
}
