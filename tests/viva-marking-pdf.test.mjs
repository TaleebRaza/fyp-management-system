import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePDFRawStream, PDFDocument, PDFHexString, PDFRawStream } from 'pdf-lib';

import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

test('Viva marking sheets pack active sessions into print-only pages for panel admins', async () => {
  const { createVivaMarkingPdf } = await importTypeScriptModuleWithDependencies('components/admin/reports/vivaMarkingPdf.ts');
  const sessions = Array.from({ length: 22 }, (_, index) => {
    const scheduledAt = new Date(Date.UTC(2026, 10, 30, 8, 30 * index));
    return {
      id: String(index),
      projectId: String(index),
      panelId: index === 21 ? 'second-panel' : 'first-panel',
      scheduledAt: scheduledAt.toISOString(),
      vivaEndsAt: new Date(scheduledAt.getTime() + 30 * 60_000).toISOString(),
      phase: index === 20 ? 'cancelled' : 'scheduled',
      locationLabel: index === 21 ? 'Lab 4' : 'Lab 3',
    };
  });
  const pdf = await createVivaMarkingPdf(
    'Final Viva',
    sessions.reverse(),
    [
      { id: 'first-panel', examinerIds: ['member-id', 'first-admin-id', 'another-member-id'], panelAdminId: 'first-admin-id', locationLabel: 'Lab 3' },
      { id: 'second-panel', examinerIds: ['second-admin-id'], panelAdminId: 'second-admin-id', locationLabel: '' },
    ],
    [
      { id: 'first-admin-id', name: 'First Admin', rollNo: 'STAFF-001' },
      { id: 'member-id', name: 'Panel Member', rollNo: 'STAFF-002' },
      { id: 'second-admin-id', name: 'Second Admin', rollNo: 'STAFF-003' },
      { id: 'another-member-id', name: 'Another Member', rollNo: 'STAFF-004' },
    ],
    new Map(sessions.map(({ projectId }) => [
      projectId,
      { title: `Team ${projectId}`, members: [{ rollNo: 'F26-001' }] },
    ]))
  );
  const document = await PDFDocument.load(await pdf.arrayBuffer());
  assert.equal(pdf.type, 'application/pdf');
  assert.equal(document.getPageCount(), 3);
  assert.equal(document.getForm().getFields().length, 0);

  const streams = document.getPages().map((page) => {
    const contents = page.node.Contents();
    assert.equal(page.node.Annots()?.size() ?? 0, 0);
    return Buffer.from(decodePDFRawStream(contents.lookup(0, PDFRawStream)).decode()).toString('ascii');
  });
  const pageText = streams.map((stream) => Array.from(
    stream.matchAll(/<([0-9A-F]+)> Tj/g),
    ([, hex]) => PDFHexString.of(hex).decodeText()
  ));
  assert.deepEqual(pageText.flat().filter((line) => /^Page \d+$/.test(line)), ['Page 1', 'Page 2', 'Page 1']);
  assert.ok(pageText[0].includes('Panel admin: First Admin'));
  assert.ok(pageText[0].includes('Room: Lab 3'));
  assert.ok(pageText[0].includes('Panel members: Panel Member, Another Member'));
  assert.ok(pageText[1].includes('Panel admin: First Admin'));
  assert.ok(pageText[2].includes('Panel admin: Second Admin'));
  assert.ok(pageText[2].includes('Room: Lab 4'));
  assert.ok(pageText[0].filter((line) => /^\d+\. Team /.test(line)).length > 10);
  assert.deepEqual(
    pageText.flat().filter((line) => /^\d+\. Team /.test(line)),
    [...Array.from({ length: 20 }, (_, index) => `${index + 1}. Team ${index}`), '1. Team 21']
  );
  assert.doesNotMatch(pageText.slice(1).flat().join('\n'), /Panel members:|Panel Member|Another Member/);
  assert.doesNotMatch(pageText.flat().join('\n'), /STAFF-|admin-id|member-id/);

  const drawing = streams.join('\n');
  assert.equal((drawing.match(/\nh\nS\n/g) ?? []).length, 21 * 7);
  assert.doesNotMatch(drawing, /\n(?:f\*?|B\*?)\n/);
  assert.deepEqual([...new Set(drawing.match(/^[\d.]+ [\d.]+ [\d.]+ [rR][gG]$/gm))].sort(), [
    '0 0 0 RG', '0 0 0 rg',
  ]);
});
