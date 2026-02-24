import { ComponentMeta } from "./ComponentMeta";

export type ComponentDefinition = {
	tag: string;         // "Alert"
	fullName: string;    // "DafCore\\Components\\Alert" or "App\\Views\\Alert"
	fileFs: string;      // real fs path OR cached extracted path
	meta?: ComponentMeta; // parsed docs (optional)
};
