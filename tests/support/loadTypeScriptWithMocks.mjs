import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

export async function loadTypeScriptWithMocks(path, modules, globals = {}) {
  const source = await readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, performance, process, console, Headers, ...globals,
    require: (name) => {
      assert.ok(name in modules, `Unexpected import ${name} in ${path}`);
      return modules[name];
    },
  });
  return exports;
}
