import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';

import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

test('Viva marking sheets paginate by examiner and leave remarks and grade fields editable', async () => {
  const { createVivaMarkingPdf } = await importTypeScriptModuleWithDependencies('components/admin/reports/vivaMarkingPdf.ts');
  const sessions = Array.from({ length: 21 }, (_, index) => {
    const scheduledAt = new Date(Date.UTC(2026, 10, 30, 8, 30 * index));
    return {
      id: String(index),
      projectId: 'team',
      panelId: 'panel',
      scheduledAt: scheduledAt.toISOString(),
      vivaEndsAt: new Date(scheduledAt.getTime() + 30 * 60_000).toISOString(),
      phase: index === 20 ? 'cancelled' : 'scheduled',
      locationLabel: 'Lab 3',
    };
  });
  const pdf = await createVivaMarkingPdf(
    'Final Viva',
    sessions,
    [{ id: 'panel', examinerIds: ['one', 'two'] }],
    [{ id: 'one', name: 'Examiner One' }, { id: 'two', name: 'Examiner Two' }],
    new Map([['team', { title: 'Example team', members: [{ rollNo: 'F26-001' }] }]])
  );
  const document = await PDFDocument.load(await pdf.arrayBuffer());
  assert.equal(pdf.type, 'application/pdf');
  assert.deepEqual(document.getPages().map((page) => page.node.Annots().size()), [70, 70, 70, 70]);
  const form = document.getForm();
  assert.equal(form.getFields()[70].getName(), 'Supervisor one.Page 2.Session 11.Remarks');
  assert.equal(form.getFields()[140].getName(), 'Supervisor two.Page 3.Session 1.Remarks');
  const remarks = form.getTextField('Supervisor one.Page 2.Session 11.Remarks');
  const grade = form.getCheckBox('Supervisor one.Page 2.Session 11.Grade A+');
  assert.equal(remarks.isMultiline(), true);
  remarks.setText('Clear presentation.\nGood answers.');
  grade.check();
  const saved = (await PDFDocument.load(await document.save())).getForm();
  assert.equal(saved.getTextField(remarks.getName()).getText(), 'Clear presentation.\nGood answers.');
  assert.equal(saved.getCheckBox(grade.getName()).isChecked(), true);
  assert.equal(saved.getCheckBox('Supervisor two.Page 4.Session 11.Grade A+').isChecked(), false);
});
