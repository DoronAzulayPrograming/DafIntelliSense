export type DafNamespace =
	| { kind: "exact"; key: string; valueFsNoExt: string }
	| { kind: "wildcard"; baseDirFs: string };
