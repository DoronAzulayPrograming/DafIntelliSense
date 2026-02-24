import * as vscode from "vscode";
import * as path from "path";
import { WorkspaceLayout } from "../core/WorkspaceLayout";
import { PhpRunner } from "./PhpRunner";

function normalizeSlashes(p: string): string {
	return p.replace(/\\/g, "/").replace(/\/+/g, "/");
}

export class PharGateway {
	constructor(private layout: WorkspaceLayout, private php: PhpRunner) {}

	private getProjectStorageUri(context: vscode.ExtensionContext): vscode.Uri {
		return context.storageUri ?? context.globalStorageUri;
	}

	private getProjectCacheDir(context: vscode.ExtensionContext): vscode.Uri {
		return vscode.Uri.joinPath(this.getProjectStorageUri(context), "phar-cache");
	}

	async resetProjectCache(context: vscode.ExtensionContext): Promise<void> {
		const cacheDir = this.getProjectCacheDir(context);
		try {
			await vscode.workspace.fs.delete(cacheDir, { recursive: true, useTrash: false });
		} catch {
			// No cache yet; nothing to delete.
		}
		await vscode.workspace.fs.createDirectory(cacheDir);
	}

	async existsPharUri(pharUri: string): Promise<boolean> {
		const ws = this.layout.getWorkspaceRootFsPath();
		if (!ws) return false;

		const u = pharUri.replace(/\\/g, "/");
		const code = `
      $u = ${JSON.stringify(u)};
      try {
        if (file_exists($u)) { echo "1"; exit(0); }
        echo "0"; exit(1);
      } catch (Throwable $e) {
        fwrite(STDERR, $e->getMessage());
        exit(2);
      }
    `;

		const r = await this.php.run(ws, code);
		return r.ok && r.out.trim() === "1";
	}

	async listPhpFilesUnder(pharBase: string): Promise<string[]> {
		const ws = this.layout.getWorkspaceRootFsPath();
		if (!ws) return [];

		const base = pharBase.replace(/\\/g, "/").replace(/\/+$/, "");
		const code = `
$base = ${JSON.stringify(base)};
try {
  if (strpos($base, "phar://") !== 0) throw new Exception("not phar uri: ".$base);

  $no = substr($base, 7);
  $pos = stripos($no, ".phar");
  if ($pos === false) throw new Exception("missing .phar in: ".$no);

  $pharFile = substr($no, 0, $pos + 5);
  $prefix = substr($no, $pos + 5);
  $prefix = trim($prefix, "/");

  if (!file_exists($pharFile)) throw new Exception("phar file not found: ".$pharFile);

  $phar = new Phar($pharFile);
  $rootPrefix = "phar://".$pharFile."/";
  $count = 0;

  foreach (new RecursiveIteratorIterator($phar) as $file) {
    $p = str_replace('\\\\','/', $file->getPathName());
    if (strpos($p, $rootPrefix) !== 0) continue;

    $rel = substr($p, strlen($rootPrefix));
    if ($prefix !== "" && stripos($rel, $prefix . "/") !== 0) continue;
    if (substr($rel, -4) !== ".php") continue;

    echo $rootPrefix . $rel . "\\n";
    $count++;
  }

  if ($count === 0) fwrite(STDERR, "PHAR scan: 0 php files under prefix: ".$prefix."\\n");
  exit(0);

} catch (Throwable $e) {
  fwrite(STDERR, "PHAR scan error: " . $e->getMessage() . "\\n");
  exit(1);
}
`.trim();

		const r = await this.php.run(ws, code);
		if (!r.ok) {
			console.error("[DAF] PHAR scan FAILED:", r.err || r.out);
			return [];
		}
		if (r.err?.trim()) console.warn("[DAF] PHAR scan WARN:", r.err.trim());

		return r.out.split("\n").map((s) => s.trim()).filter(Boolean);
	}

	async extractFileToCache(pharUri: string, context: vscode.ExtensionContext): Promise<string | null> {
		const ws = this.layout.getWorkspaceRootFsPath();
		if (!ws) return null;

		const cacheDir = this.getProjectCacheDir(context);
		await vscode.workspace.fs.createDirectory(cacheDir);

		const safeRel = pharUri.replace(/^phar:\/\//, "").replace(/[:]/g, "_");
		const outFile = vscode.Uri.joinPath(cacheDir, safeRel);

		const parent = vscode.Uri.joinPath(cacheDir, path.dirname(safeRel));
		await vscode.workspace.fs.createDirectory(parent);

		const code = `
      $src = ${JSON.stringify(pharUri.replace(/\\/g, "/"))};
      $dst = ${JSON.stringify(outFile.fsPath.replace(/\\/g, "/"))};
      try {
        $dir = dirname($dst);
        if (!is_dir($dir)) { mkdir($dir, 0777, true); }
        $c = @file_get_contents($src);
        if ($c === false) { fwrite(STDERR, "cannot read phar file: ".$src); exit(1); }
        file_put_contents($dst, $c);
        echo $dst;
        exit(0);
      } catch (Throwable $e) {
        fwrite(STDERR, $e->getMessage());
        exit(2);
      }
    `;

		const r = await this.php.run(ws, code);
		if (!r.ok) {
			console.error("[DAF] extractPharFileToCache failed:", r.err || r.out);
			return null;
		}
		return normalizeSlashes(r.out.trim());
	}

	async readPharUriText(pharUri: string): Promise<string | null> {
		const ws = this.layout.getWorkspaceRootFsPath();
		if (!ws) return null;

		const code = `
      $src = ${JSON.stringify(pharUri.replace(/\\/g, "/"))};
      try {
        $c = @file_get_contents($src);
        if ($c === false) { fwrite(STDERR, "cannot read phar file: ".$src); exit(1); }
        echo $c;
        exit(0);
      } catch (Throwable $e) {
        fwrite(STDERR, $e->getMessage());
        exit(2);
      }
    `;

		const r = await this.php.run(ws, code);
		if (!r.ok) return null;
		return r.out;
	}
}
