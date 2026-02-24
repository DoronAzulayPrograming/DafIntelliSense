import * as vscode from "vscode";
import * as path from "path";
import { DafNamespace } from "./DafNamespace";
import { WorkspaceLayout } from "../core/WorkspaceLayout";
import { FsGateway } from "../infra/FsGateway";

function normalizeSlashes(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/");
}

const builtInSkippedPhars = new Set<string>(["dafdb.phar", "dafglobals.phar"]);

export class NamespaceProvider {
	constructor(private layout: WorkspaceLayout, private fs: FsGateway) {}

	private namespaceToFsPath(ns: string, appBaseFs: string): string {
		let n = normalizeSlashes(ns.trim());

		if (path.isAbsolute(n) || /^[A-Za-z]:\//.test(n)) return n;

		if (n.startsWith("Views/")) {
			n = n.slice("Views/".length);
			return path.join(appBaseFs, "Views", n);
		}

		return path.join(appBaseFs, n);
	}

	getFromSettings(appBaseFs: string): DafNamespace[] {
		const cfg = vscode.workspace.getConfiguration("daf");
		const arr: string[] = cfg.get("namespaces") ?? [];
		const out: DafNamespace[] = [];

		for (const raw of arr) {
			if (!raw || typeof raw !== "string") continue;
			const ns = raw.trim();
			if (!ns) continue;

			const normalized = normalizeSlashes(ns);
			const isWildcard = normalized.endsWith("/*") || normalized.endsWith("\\*") || normalized.endsWith("*");

			if (isWildcard) {
				const withoutStar = normalized.replace(/[\\\/]\*\s*$/, "").replace(/\*\s*$/, "");
				const baseDirFs = this.namespaceToFsPath(withoutStar, appBaseFs);
				out.push({ kind: "wildcard", baseDirFs });
				continue;
			}

			const parts = ns.split("\\");
			const key = parts[parts.length - 1] ?? "";
			if (!key) continue;

			const valueFsNoExt = this.namespaceToFsPath(normalized, appBaseFs);
			out.push({ kind: "exact", key, valueFsNoExt });
		}

		return out;
	}

	private getUserSkippedPhars(): string[] {
		const cfg = vscode.workspace.getConfiguration("daf");
		const arr: string[] = cfg.get("skipPhars") ?? [];
		return arr
			.map((s) => normalizeSlashes(String(s ?? "").trim()).toLowerCase())
			.filter(Boolean);
	}

	private shouldSkipPhar(pharFsPath: string, userSkips: string[]): boolean {
		const normalizedPath = normalizeSlashes(pharFsPath).toLowerCase();
		const baseName = normalizedPath.split("/").pop() ?? "";

		if (builtInSkippedPhars.has(baseName)) {
			return true;
		}

		for (const skip of userSkips) {
			if (skip.includes("/")) {
				if (normalizedPath.includes(skip)) return true;
				continue;
			}

			if (baseName === skip) return true;
			if (normalizedPath.includes(skip)) return true;
		}

		return false;
	}

	async getHardcoded(): Promise<DafNamespace[]> {
		const ws = this.layout.getWorkspaceRootFsPath();
		if (!ws) return [];

		const out: DafNamespace[] = [];
		const seen = new Set<string>();
		const userSkips = this.getUserSkippedPhars();

		// Discover all PHAR packages under vendor and use their PHAR root.
		const phars = await vscode.workspace.findFiles(
			new vscode.RelativePattern(ws, "vendor/**/*.phar"),
			"**/node_modules/**",
			500
		);

		for (const phar of phars) {
			const pharAbs = normalizeSlashes(phar.fsPath);
			if (this.shouldSkipPhar(pharAbs, userSkips)) continue;
			const pharRoot = `phar://${pharAbs}`;
			if (seen.has(pharRoot)) continue;
			seen.add(pharRoot);
			out.push({ kind: "wildcard", baseDirFs: pharRoot });
		}

		return out;
	}
}
