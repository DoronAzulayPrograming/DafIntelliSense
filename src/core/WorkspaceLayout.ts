import * as vscode from "vscode";
import * as path from "path";

export class WorkspaceLayout {
	getWorkspaceRootFsPath(): string | null {
		const wf = vscode.workspace.workspaceFolders?.[0];
		return wf?.uri.fsPath ?? null;
	}

	getWorkspaceFolderName(): string | null {
		const ws = this.getWorkspaceRootFsPath();
		return ws ? path.basename(ws) : null;
	}

	getAppBaseFsPath(): string | null {
		const ws = this.getWorkspaceRootFsPath();
		const appName = this.getWorkspaceFolderName();
		if (!ws || !appName) return null;
		return path.join(ws, appName);
	}

	getViewsRootFsPath(): string | null {
		const appBase = this.getAppBaseFsPath();
		if (!appBase) return null;
		return path.join(appBase, "Views");
	}
}
