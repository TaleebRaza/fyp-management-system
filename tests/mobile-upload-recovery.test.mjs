import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { importTypeScriptModule } from './support/importTypeScript.mjs';

// Deterministic hook state: rerenders retain state, remounts get a fresh instance.
function hooks() {
  const state = [];
  let index = 0;
  return {
    render: fn => { index = 0; return fn(); },
    react: {
      useState: initial => {
        const slot = index++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
      },
      useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {},
    },
  };
}

async function load(file, dependencies, window) {
  const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, window, console,
    require: name => dependencies[name.split('/').at(-1)] ?? {},
  });
  return exports;
}

function storageWindow() {
  const values = new Map();
  return { sessionStorage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } };
}

test('only an interrupted PDF flow returns to My Project; navigation and other accounts stay normal', async () => {
  const window = storageWindow();
  const recovery = await load('components/student/draft/studentUploadRecovery.ts', {}, window);
  async function mount(user) {
    const runner = hooks();
    let openedViva = false;
    const { useStudentDashboardNavigation } = await load('components/student/hooks/useStudentDashboardNavigation.tsx', {
      react: runner.react, studentUploadRecovery: recovery,
      'jsx-runtime': { jsx: () => null },
    }, window);
    return { render: () => runner.render(() => useStudentDashboardNavigation(false, () => { openedViva = true; }, user)), viva: () => openedViva };
  }
  const fresh = await mount('s1');
  assert.equal(fresh.render().activeTab, 'overview');
  fresh.render().setActiveTab('project');
  assert.equal(fresh.render().activeTab, 'project');
  assert.equal((await mount('s1')).render().activeTab, 'overview');
  recovery.markStudentUploadRecovery('s1');
  assert.equal((await mount('s2')).render().activeTab, 'overview');
  const recovered = await mount('s1');
  assert.equal(recovered.render().activeTab, 'project');
  assert.equal(recovered.render().recoveringUpload, true);
  recovery.clearStudentUploadRecovery('s1'); // Existing successful-submission/reset cleanup.
  assert.equal(recovered.render().recoveringUpload, false);
  recovery.markStudentUploadRecovery('s1');
  recovered.render().setActiveTab('overview');
  assert.equal((await mount('s1')).render().activeTab, 'overview');
  recovery.markStudentUploadRecovery('s1');
  const viva = await mount('s1');
  viva.render().navItems.find(item => item.id === 'viva').onClick();
  assert.equal(viva.viva(), true);
  assert.equal(recovery.hasStudentUploadRecovery('s1'), false);
});

test('denied session storage and server rendering cannot break navigation', async () => {
  for (const window of [undefined, { get sessionStorage() { throw new Error('Denied'); } }]) {
    const recovery = await load('components/student/draft/studentUploadRecovery.ts', {}, window);
    assert.doesNotThrow(() => recovery.markStudentUploadRecovery('s1'));
    assert.equal(recovery.hasStudentUploadRecovery('s1'), false);
    assert.doesNotThrow(() => recovery.clearStudentUploadRecovery('s1'));
  }
});

test('opening the PDF picker flushes edits before the debounce and cleanup clears recovery', async () => {
  const window = storageWindow();
  const recovery = await load('components/student/draft/studentUploadRecovery.ts', {}, window);
  const draft = await importTypeScriptModule('components/student/draft/studentProjectDraft.ts');
  const values = new Map();
  let savedFile = null;
  const storage = {
    cleanupBrowserDrafts: async () => {},
    readBrowserDraft: key => values.get(key),
    writeBrowserDraft: (key, value) => values.set(key, value),
    clearBrowserDraft: key => values.delete(key),
    readBrowserFileDraft: async () => savedFile,
    writeBrowserFileDraft: async (_key, file) => { savedFile = file; },
    clearBrowserFileDraft: async () => { savedFile = null; },
  };
  const runner = hooks();
  const { useStudentProjectDraft } = await load('components/student/hooks/useStudentProjectDraft.ts', {
    react: runner.react, studentUploadRecovery: recovery, studentProjectDraft: draft, browserDraftStorage: storage,
  }, window);
  const render = () => runner.render(() => useStudentProjectDraft('s1'));
  await render().restoreProjectDraft(draft.EMPTY_STUDENT_PROJECT_DRAFT);
  render().setTitle('Latest title');
  render().setDesc('Latest description');
  render().prepareProjectFileSelection();
  assert.equal(values.get(draft.getStudentProjectDraftKey('s1')).title, 'Latest title');
  assert.equal(values.get(draft.getStudentProjectDraftKey('s1')).desc, 'Latest description');
  assert.equal(recovery.hasStudentUploadRecovery('s1'), true);
  const pdf = { name: 'dummy.pdf', size: 100 };
  await render().handleProjectFileChange(pdf);
  assert.equal(render().file, pdf);
  await render().clearStoredProjectDraft();
  assert.equal(render().file, null);
  assert.equal(savedFile, null);
  assert.equal(recovery.hasStudentUploadRecovery('s1'), false);
  assert.equal(values.size, 0);
});
