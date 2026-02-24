import * as vscode from "vscode";
import { WorkspaceLayout } from "./core/WorkspaceLayout";
import { RefreshScheduler } from "./core/RefreshScheduler";
import { PhpRunner } from "./infra/PhpRunner";
import { FsGateway } from "./infra/FsGateway";
import { PharGateway } from "./infra/PharGateway";
import { NamespaceProvider } from "./namespaces/NamespaceProvider";
import { ComponentIndex } from "./components/ComponentIndex";
import { ComponentResolver } from "./components/ComponentResolver";
import { TagParser } from "./components/TagParser";
import { DafLanguageFeatures } from "./features/DafLanguageFeatures";
import { ComponentDocParser } from "./components/ComponentDocParser";
import { DafHoverProvider } from "./features/DafHoverProvider";
import { DafSemanticTokensProvider } from "./features/DafSemanticTokensProvider";
import { DafTagDecorationProvider } from "./features/DafTagDecorationProvider";
import { DafParamDiagnosticsProvider } from "./features/DafParamDiagnosticsProvider";


export async function activate(context: vscode.ExtensionContext) {
	//console.log("DAF IntelliSense activated (multi-file OOP)");

	// composition
	const layout = new WorkspaceLayout();
	const php = new PhpRunner();
	const fs = new FsGateway();
	const phar = new PharGateway(layout, php);
	const nsProvider = new NamespaceProvider(layout, fs);

	const resolver = new ComponentResolver(fs, phar);
	const tagParser = new TagParser();

	const docParser = new ComponentDocParser();

	const idx = new ComponentIndex(layout, fs, phar, nsProvider, docParser);
	const features = new DafLanguageFeatures(idx, resolver, tagParser, docParser);
	const hover = new DafHoverProvider(idx, resolver, tagParser, docParser);
	const semanticTokens = new DafSemanticTokensProvider(idx);
	const tagDecorations = new DafTagDecorationProvider(idx);
	const paramDiagnostics = new DafParamDiagnosticsProvider(idx, resolver, docParser);

	hover.register(context);
	semanticTokens.register(context);
	tagDecorations.register(context);
	paramDiagnostics.register(context);

	const scheduler = new RefreshScheduler(150);
	const indexStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	context.subscriptions.push(indexStatus);

	const refreshCore = async () => {
		await idx.refresh(context);
		semanticTokens.refresh();
		tagDecorations.refresh();
		await paramDiagnostics.refresh();
	};

	const refresh = async (showPopup: boolean) => {
		const run = async () => {
			indexStatus.text = "$(sync~spin) DAF: Indexing components...";
			indexStatus.tooltip = "DAF IntelliSense is scanning the workspace";
			indexStatus.show();
			try {
				await refreshCore();
			} finally {
				indexStatus.hide();
			}
		};

		if (showPopup) {
			await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: "DAF IntelliSense: Scanning workspace components...",
					cancellable: false,
				},
				run
			);
			return;
		}

		await run();
	};

	// Rebuild PHAR extraction cache on each extension load for this workspace only.
	await phar.resetProjectCache(context);

	// initial build
	await refresh(true);

	// watchers
	const workspaceRoot = idx.getWorkspaceRootFs();
	if (!workspaceRoot) {
		vscode.window.showErrorMessage(
			"DAF IntelliSense: Could not resolve workspace root."
		);
	} else {
		const watchers = idx.createWorkspaceWatchers();
		const pendingEvents: Array<{
			kind: "appPhp" | "vendorPhp" | "vendorPhar";
			type: "create" | "change" | "delete";
			fsPath: string;
		}> = [];

		const scheduleApply = () =>
			scheduler.schedule(async () => {
				if (pendingEvents.length === 0) {
					return;
				}
				const batch = pendingEvents.splice(0, pendingEvents.length);

				indexStatus.text = "$(sync~spin) DAF: Updating component index...";
				indexStatus.tooltip = "DAF IntelliSense is updating changed files";
				indexStatus.show();
				try {
					await idx.applyWorkspaceFileEvents(batch, context);
					semanticTokens.refresh();
					tagDecorations.refresh();
					await paramDiagnostics.refresh();
				} finally {
					indexStatus.hide();
				}
			});

		for (const { kind, watcher } of watchers) {
			watcher.onDidCreate((uri) => {
				pendingEvents.push({ kind, type: "create", fsPath: uri.fsPath });
				scheduleApply();
			});
			watcher.onDidChange((uri) => {
				pendingEvents.push({ kind, type: "change", fsPath: uri.fsPath });
				scheduleApply();
			});
			watcher.onDidDelete((uri) => {
				pendingEvents.push({ kind, type: "delete", fsPath: uri.fsPath });
				scheduleApply();
			});
			context.subscriptions.push(watcher);
		}
	}

	// language features
	features.register(context);
}

export function deactivate() {}
