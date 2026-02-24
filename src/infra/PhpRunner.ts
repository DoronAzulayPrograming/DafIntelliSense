import { spawn } from "child_process";

export class PhpRunner {
	run(cwd: string, code: string): Promise<{ ok: boolean; out: string; err: string }> {
		return new Promise((resolve) => {
			const p = spawn("php", ["-r", code], {
				cwd,
				shell: false,
				env: process.env,
			});

			let out = "";
			let err = "";

			p.stdout.on("data", (d) => (out += d.toString()));
			p.stderr.on("data", (d) => (err += d.toString()));
			p.on("error", (e) => resolve({ ok: false, out: "", err: String(e) }));
			p.on("close", (code) => resolve({ ok: code === 0, out, err }));
		});
	}
}
