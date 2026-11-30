import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';

import { VIVA_GRADE_SCALE } from '../../../lib/viva';
import type { VivaPanelDto } from '../../../lib/vivaPanelAdmin';
import type { VivaExaminerOption, VivaTeamOption } from '../../../lib/vivaRoundAdmin';
import type { VivaScheduleDto } from '../../../lib/vivaScheduling';
import { wrapLine } from '../../reports/pdfReport';

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 32;
const DETAILS_WIDTH = 258;
const MARKING_X = MARGIN + DETAILS_WIDTH + 16;
const BORDER = rgb(0.36, 0.4, 0.45);

export async function createVivaMarkingPdf(
  roundName: string,
  schedules: VivaScheduleDto[],
  panels: VivaPanelDto[],
  examiners: VivaExaminerOption[],
  teamsById: ReadonlyMap<string, VivaTeamOption>
) {
  const panelsById = new Map(panels.map((panel) => [panel.id, panel]));
  const examinersById = new Map(examiners.map((examiner) => [examiner.id, examiner]));
  const byExaminer = new Map<string, VivaScheduleDto[]>();
  for (const schedule of schedules.filter(({ phase }) => phase !== 'cancelled')
    .sort((first, second) => first.scheduledAt.localeCompare(second.scheduledAt))) {
    const panel = panelsById.get(schedule.panelId);
    if (!panel?.examinerIds.length) throw new Error('A scheduled Viva is missing its panel examiners.');
    for (const id of panel.examinerIds) {
      const assigned = byExaminer.get(id) ?? [];
      assigned.push(schedule);
      byExaminer.set(id, assigned);
    }
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle('Viva marking sheets');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const form = pdf.getForm();
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  for (const [id, sessions] of byExaminer) {
    const examiner = examinersById.get(id);
    const examinerLabel = examiner ? [examiner.name, examiner.rollNo].filter(Boolean).join(' / ') : id;
    let page: PDFPage | undefined;
    let rows = 0;
    let y = 0;
    for (const [index, schedule] of sessions.entries()) {
      const team = teamsById.get(schedule.projectId);
      const title = wrapLine(bold, `${index + 1}. ${team?.title || schedule.projectId}`, DETAILS_WIDTH, 9);
      const details = [
        time.formatRange(new Date(schedule.scheduledAt), new Date(schedule.vivaEndsAt)),
        `Room: ${schedule.locationLabel || 'To be assigned'}`,
        team?.members.map(({ rollNo, name }) => rollNo || name).join(', ') || '',
      ].flatMap((line) => line ? wrapLine(regular, line, DETAILS_WIDTH, 8) : []);
      const height = Math.max(68, 12 + (title.length + details.length) * 10);
      if (!page || rows === 10 || y - height < MARGIN) {
        page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
        page.drawText('Viva marking sheet', { x: MARGIN, y: 793, font: bold, size: 19 });
        y = 771;
        for (const label of [`Supervisor: ${examinerLabel}`, `Round: ${roundName}`]) {
          for (const line of wrapLine(regular, label, PAGE_WIDTH - 2 * MARGIN, 10)) {
            page.drawText(line, { x: MARGIN, y, font: regular, size: 10 });
            y -= 12;
          }
        }
        y -= 6;
        rows = 0;
        page.drawText(`Page ${pdf.getPageCount()}`, { x: MARGIN, y: 19, font: regular, size: 8 });
      }

      for (const [lineIndex, line] of title.entries()) {
        page.drawText(line, { x: MARGIN, y: y - lineIndex * 10, font: bold, size: 9 });
      }
      for (const [lineIndex, line] of details.entries()) {
        page.drawText(line, { x: MARGIN, y: y - (title.length + lineIndex) * 10, font: regular, size: 8 });
      }

      const fieldName = `Supervisor ${id} session ${index + 1}`;
      page.drawText('Remarks', { x: MARKING_X, y, font: bold, size: 8 });
      const remarks = form.createTextField(`${fieldName} remarks`);
      remarks.enableMultiline();
      remarks.addToPage(page, {
        x: MARKING_X, y: y - 34, width: PAGE_WIDTH - MARGIN - MARKING_X, height: 29,
        borderColor: BORDER, borderWidth: 0.7, font: regular,
      });
      remarks.setFontSize(9);
      page.drawText('Grade (tick one)', { x: MARKING_X, y: y - 51, font: bold, size: 8 });
      for (const [gradeIndex, { grade }] of VIVA_GRADE_SCALE.entries()) {
        const x = MARKING_X + 64 + gradeIndex * 29;
        form.createCheckBox(`${fieldName} grade ${grade}`).addToPage(page, {
          x, y: y - 53, width: 9, height: 9, borderColor: BORDER, borderWidth: 0.7,
        });
        page.drawText(grade, { x: x + 12, y: y - 51, font: regular, size: 8 });
      }

      y -= height;
      rows += 1;
    }
  }

  return new Blob([new Uint8Array(await pdf.save()).buffer], { type: 'application/pdf' });
}
