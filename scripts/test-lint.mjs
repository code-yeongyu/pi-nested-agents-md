import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// Give each violation its own file: an unrelated parser error must never pass a rule test.
const violations = {
	"typescript(no-explicit-any)": "export const id = (value: any) => value;",
	"typescript(no-non-null-assertion)": "export const first = (items: string[]) => items[0]!;",
	"typescript(consistent-type-imports)": 'import { Stats } from "node:fs"; export type Result = Stats;',
	"typescript(no-import-type-side-effects)": 'import { type Stats } from "node:fs"; export type Result = Stats;',
	"eslint(prefer-const)": "let count = 1; export const result = count;",
	"eslint(eqeqeq)": 'export const loose = (x: unknown) => x == "0";',
	"eslint(no-debugger)": "debugger;",
	"eslint(no-unused-vars)": "const unused = 1;",
	"eslint(no-restricted-syntax)": "export function size() { return arguments.length; }",
	"eslint(no-eval)": 'export const result = eval("1");',
	"typescript(consistent-type-exports)": "type Key = number; export { Key };",
	"typescript(prefer-optional-chain)": "export const size = (s?: string[]) => s && s.length;",
	"project(no-implicit-any-let)": "let count; count = 1; export { count };",
	"project(no-empty-type-parameters)": "export interface Entry<> { id: string }",
	"project(use-export-type)": "type Key = number; export { type Key };",
	"project(no-unused-imports)": 'import { join as _join } from "node:path";',
	"project(no-dynamic-namespace-access)": 'import * as fs from "node:fs"; export const read = fs["readFile"];',
	"project(no-void-type-return)": "export function finish(): void { return undefined; }",
	"project(getter-return)": "export class Box { get value() { if (ready) return 1; } }",
	"project(no-this-in-static)": "export class Box { size = 1; static nameOf() { return this.name; } }",
	"project(use-arrow-function)": "export const f = function () { return 1; };",
	"project(no-assign-in-expressions)": "export function f(x: number) { return x = 2; }",
	"project(no-tail-continue)": "for (const x of items) { log(x); continue; }",
	"project(no-string-case-mismatch)": 'export const matches = (x: string) => x.toLowerCase() === "A";',
	"project(no-flat-map-identity)": "export const flat = [[1]].flatMap((row) => row);",
	"project(no-void-element-children)": 'React.createElement("br", null, "child");',
	"project(no-accumulator-copy)": "items.reduce((total, part) => Object.assign({}, total, part), {});",
	"project(no-useless-string-raw)": "export const text = String.raw`plain`;",
	"project(simple-number-keys)": "export const values = { 0xff: true };",
	"project(regex-clarity)": "export const pattern = /[^]/;",
};

// Exercise the four original exceptions and valid counterparts of the plugin checks.
const valid = `
import * as paths from "path";
export interface Marker {}
export const control = /\\x00/;
export const read = (data: Record<string, string>) => paths.basename(data["name"] ?? "");
export const getName = function (this: { name: string }) { return () => this.name; };
export const lengths = (rows: string[][]) => rows.flatMap((row) => row.length);
export class Box {
	get value() { return 1; }
	static create() { return new Box(); }
}
export function visit(values: string[]): void {
	for (const value of values) {
		if (!value) continue;
		console.log(value.toUpperCase() === "YES");
	}
}
`;

function bun(command, args, input) {
	const result = spawnSync(process.execPath, [command, "--no-script", ...args], { input, encoding: "utf8" });
	if (result.error) throw result.error;
	return result;
}

const dir = mkdtempSync(join(tmpdir(), "nested-lint-"));
try {
	const fixtures = Object.entries(violations);
	for (const [index, [, code]] of fixtures.entries()) writeFileSync(join(dir, `${index}.ts`), code);
	writeFileSync(join(dir, "valid.ts"), valid);
	const lint = bun("lint", ["--config", ".oxlintrc.json", "--type-aware", "--format=json", dir]);
	assert.equal(lint.status, 1, lint.stderr);
	const { diagnostics, number_of_files } = JSON.parse(lint.stdout);
	assert.equal(number_of_files, fixtures.length + 1);
	assert.deepEqual(
		diagnostics.filter((item) => basename(item.filename) === "valid.ts"),
		[],
	);
	for (const [index, [rule]] of fixtures.entries()) {
		const errors = diagnostics.filter(
			(item) => basename(item.filename) === `${index}.ts` && item.severity === "error",
		);
		assert.ok(
			errors.some((item) => item.code === rule),
			`Missing ${rule}: ${JSON.stringify(errors)}`,
		);
	}
	console.log(`Verified ${fixtures.length} lint failures and one clean file.`);
} finally {
	rmSync(dir, { recursive: true, force: true });
}

const formatArgs = ["--stdin-filepath=src/fixture.ts"];
const a = 'import { a } from "./a";';
const z = 'import { z } from "./z";';
const body = "export function sum() {\n\treturn a + z;\n}\n";
const unordered = `${z}\n${a}\n\n${body}`;
const ordered = `${a}\n${z}\n\n${body}`;
assert.equal(bun("fmt", ["--check", ...formatArgs], unordered).status, 1);
const formatted = bun("fmt", formatArgs, unordered.replace("\t", "  "));
assert.equal(formatted.status, 0, formatted.stderr);
assert.equal(formatted.stdout, ordered);
assert.equal(bun("fmt", ["--check", ...formatArgs], ordered).status, 0);
// Three columns of indentation + 18 columns of syntax + 99 characters = 120.
const line = (length) => `export function example() {\n\tcombine("${"x".repeat(length)}", true);\n}\n`;
assert.equal(bun("fmt", ["--check", ...formatArgs], line(99)).status, 0);
assert.equal(bun("fmt", ["--check", ...formatArgs], line(100)).status, 1);
console.log("Verified import order, tab width, line width and format check mode.");
