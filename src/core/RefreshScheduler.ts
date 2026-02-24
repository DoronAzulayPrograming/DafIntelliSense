export class RefreshScheduler {
	private t: NodeJS.Timeout | null = null;
	private inFlight = false;
	private pending = false;

	constructor(private delayMs: number) {}

	schedule(fn: () => Promise<void>) {
		if (this.t) clearTimeout(this.t);
		this.t = setTimeout(async () => {
			this.t = null;
			await this.run(fn);
		}, this.delayMs);
	}

	private async run(fn: () => Promise<void>) {
		if (this.inFlight) {
			this.pending = true;
			return;
		}
		this.inFlight = true;
		try {
			await fn();
		} finally {
			this.inFlight = false;
			if (this.pending) {
				this.pending = false;
				await this.run(fn);
			}
		}
	}
}