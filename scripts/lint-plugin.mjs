// TypeScript checks not covered (or only partially covered) by Bun's native rules.
// Use Bun's ESTree nodes and scope analysis; no second parser or compiler API.
function rule(message, listeners) {
	return {
		meta: { schema: [], type: "problem" },
		create(context) {
			return listeners((node) => context.report({ node, message }), context.sourceCode);
		},
	};
}

function memberName(node) {
	if (node?.type !== "MemberExpression") return;
	return node.computed ? node.property.value : node.property.name;
}

function enclosingFunction(node) {
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(parent.type)) return parent;
	}
}

function isStaticReceiver(node) {
	for (let parent = node.parent; parent; parent = parent.parent) {
		if (parent.type === "StaticBlock") return true;
		if (parent.type === "PropertyDefinition" || parent.type === "MethodDefinition") return parent.static;
		if (parent.type === "FunctionDeclaration") return false;
		if (parent.type === "FunctionExpression" && parent.parent.type !== "MethodDefinition") return false;
	}
	return false;
}

function isTailContinue(node) {
	let current = node;
	while (current.parent.type === "BlockStatement" || current.parent.type === "IfStatement") {
		if (current.parent.type === "BlockStatement" && current.parent.body.at(-1) !== current) return false;
		current = current.parent;
	}
	const loop = current.parent;
	return (
		/^(?:For(?:In|Of)?|While|DoWhile)Statement$/.test(loop.type) &&
		(!node.label || node.label.name === loop.parent.label?.name)
	);
}

const voidElements = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

const rules = {
	"no-implicit-any-let": rule("Initialize this variable or specify its type.", (report) => ({
		VariableDeclarator(node) {
			if (node.init || node.id.typeAnnotation || node.parent.declare) return;
			if (!["ForInStatement", "ForOfStatement"].includes(node.parent.parent.type)) report(node);
		},
	})),
	"no-empty-type-parameters": rule("Remove the empty type parameter list.", (report, source) => ({
		"TSInterfaceDeclaration, TSTypeAliasDeclaration"(node) {
			const start = source.getTokenAfter(node.id);
			if (start?.value === "<" && source.getTokenAfter(start)?.value === ">") report(node);
		},
	})),
	"use-export-type": rule("Group type-only exports with export type.", (report) => ({
		ExportNamedDeclaration(node) {
			if (
				node.exportKind !== "type" &&
				node.specifiers.length &&
				node.specifiers.every((s) => s.exportKind === "type")
			)
				report(node);
		},
	})),
	// The underscore exception for parameters and locals does not extend to imports.
	"no-unused-imports": rule("Remove the unused import.", (report, source) => ({
		ImportDeclaration(node) {
			for (const binding of source.getDeclaredVariables(node)) {
				if (binding.name.startsWith("_") && !binding.references.length) report(binding.identifiers[0]);
			}
		},
	})),
	"no-dynamic-namespace-access": rule("Access namespace imports with a static property.", (report, source) => ({
		ImportNamespaceSpecifier(node) {
			for (const binding of source.getDeclaredVariables(node)) {
				for (const { identifier } of binding.references) {
					const access = identifier.parent;
					if (access.type === "MemberExpression" && access.computed && access.object === identifier)
						report(access);
				}
			}
		},
	})),
	"no-void-type-return": rule("Do not return a value from a void function.", (report) => ({
		ReturnStatement(node) {
			if (node.argument && enclosingFunction(node)?.returnType?.typeAnnotation.type === "TSVoidKeyword")
				report(node);
		},
	})),
	// The native getter-return rule defers to tsc for .ts. Check implicit exits and bare returns too.
	"getter-return": rule("Return a value on every path through a getter.", (report) => ({
		onCodePathSegmentEnd(segment, node) {
			if (segment.reachable && node.type === "FunctionExpression" && node.parent.kind === "get") report(node);
		},
		ReturnStatement(node) {
			if (!node.argument && enclosingFunction(node)?.parent.kind === "get") report(node);
		},
	})),
	"no-this-in-static": rule("Refer to the class by name in static members.", (report) => ({
		"ThisExpression, Super"(node) {
			if (isStaticReceiver(node)) report(node);
		},
	})),
	"use-arrow-function": rule("Use an arrow for an anonymous function without its own receiver.", (report) => {
		const usesReceiver = new WeakSet();
		return {
			// Nested arrows capture this; nested functions and class members do not.
			ThisExpression(node) {
				for (let parent = node.parent; parent; parent = parent.parent) {
					if (parent.type === "FunctionExpression") {
						usesReceiver.add(parent);
						return;
					}
					if (["FunctionDeclaration", "PropertyDefinition", "StaticBlock"].includes(parent.type)) return;
				}
			},
			"FunctionExpression:exit"(node) {
				if (node.id || node.generator || usesReceiver.has(node)) return;
				if (node.parent.type === "MethodDefinition" || node.parent.method) return;
				if (["get", "set"].includes(node.parent.kind)) return;
				report(node);
			},
		};
	}),
	"no-assign-in-expressions": rule("Move the assignment out of the expression.", (report) => ({
		AssignmentExpression(node) {
			const parent = node.parent;
			if (parent.type === "ExpressionStatement" || parent.type === "ArrowFunctionExpression") return;
			if (parent.type === "ForStatement" && parent.test !== node) return;
			report(node);
		},
	})),
	"no-tail-continue": rule("Remove the redundant continue at the end of the loop.", (report) => ({
		ContinueStatement(node) {
			if (isTailContinue(node)) report(node);
		},
	})),
	"no-string-case-mismatch": rule("Compare with a string of the matching case.", (report) => ({
		BinaryExpression(node) {
			if (!["===", "!==", "==", "!="].includes(node.operator)) return;
			const [call, literal] =
				typeof node.left.value === "string" ? [node.right, node.left] : [node.left, node.right];
			const method = memberName((call.type === "ChainExpression" ? call.expression : call).callee);
			if (
				typeof literal.value === "string" &&
				["toLowerCase", "toUpperCase"].includes(method) &&
				literal.value[method]() !== literal.value
			)
				report(node);
		},
	})),
	"no-flat-map-identity": rule("Use flat() instead of an identity flatMap callback.", (report) => ({
		CallExpression(node) {
			if (memberName(node.callee) !== "flatMap") return;
			const callback = node.arguments[0];
			if (callback?.params?.[0]?.type !== "Identifier" || callback.async || callback.generator) return;
			const { body } = callback;
			const result =
				body.type === "BlockStatement" && body.body.length === 1 && body.body[0].type === "ReturnStatement"
					? body.body[0].argument
					: body;
			if (result?.type === "Identifier" && callback.params[0].name === result.name) report(node);
		},
	})),
	// The built-in React rule skips createElement calls in plain .ts files.
	"no-void-element-children": rule("Void elements cannot have children.", (report) => ({
		CallExpression(node) {
			if (memberName(node.callee) !== "createElement" || node.callee.object.name !== "React") return;
			const [tag, props] = node.arguments;
			if (!voidElements.has(tag?.value)) return;
			if (
				node.arguments.length > 2 ||
				props?.properties?.some(({ key }) =>
					["children", "dangerouslySetInnerHTML"].includes(key?.name ?? key?.value),
				)
			)
				report(node);
		},
	})),
	"no-accumulator-copy": rule("Do not copy the accumulator on each reduction.", (report, source) => ({
		CallExpression(node) {
			if (!["reduce", "reduceRight"].includes(memberName(node.callee))) return;
			const fn = node.arguments[0];
			const acc = fn?.params?.[0];
			if (acc?.type !== "Identifier") return;
			const binding = source.getDeclaredVariables(fn).find((item) => item.identifiers.includes(acc));
			for (const { identifier } of binding?.references ?? []) {
				const usage = identifier.parent;
				// Native no-accumulating-spread only checks two-parameter callbacks.
				if (usage.type === "SpreadElement" && fn.params.length !== 2) report(usage);
				if (
					memberName(usage.callee) === "assign" &&
					usage.callee.object.name === "Object" &&
					usage.arguments[0] !== identifier
				)
					report(usage);
			}
		},
	})),
	"no-useless-string-raw": rule("Remove String.raw when there are no escapes.", (report) => ({
		TaggedTemplateExpression(node) {
			if (
				memberName(node.tag) === "raw" &&
				node.tag.object.name === "String" &&
				node.quasi.quasis.every((part) => !part.value.raw.includes("\\"))
			)
				report(node);
		},
	})),
	"simple-number-keys": rule("Use a simple decimal property name.", (report) => ({
		Literal(node) {
			if (node.parent.key !== node || node.parent.computed) return;
			if (node.bigint != null || (typeof node.value === "number" && /_|^0[xob]/i.test(node.raw))) report(node);
		},
	})),
	"regex-clarity": rule("Avoid empty negated classes and adjacent spaces in regex literals.", (report) => ({
		Literal(node) {
			if (!node.regex) return;
			const pattern = node.regex.pattern.replace(/\\./gs, "_");
			if (pattern.includes("[^]") || pattern.includes("  ")) report(node);
		},
	})),
};

export default { meta: { name: "project" }, rules };
