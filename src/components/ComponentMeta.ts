export type ComponentParamMeta = {
	name: string;
	type: string;
	required: boolean;
	defaultValue?: string;
	description?: string;
};

export type ComponentMeta = {
	name: string;          // Component name (tag)
	summary?: string;      // short description
	params: ComponentParamMeta[];
	sourceFile?: string;   // primary file path used to read meta
	classFile?: string;    // component class file path
	viewFile?: string;     // component view/template file path
	notes?: string[];
};
