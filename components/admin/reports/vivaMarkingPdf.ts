import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';

import { VIVA_GRADE_SCALE } from '../../../lib/viva';
import type { VivaPanelDto } from '../../../lib/vivaPanelAdmin';
import type { VivaExaminerOption, VivaTeamOption } from '../../../lib/vivaRoundAdmin';
import type { VivaScheduleDto } from '../../../lib/vivaScheduling';
import { wrapLine } from '../../reports/pdfReport';

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 28;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const HEADER_COLUMN_WIDTH = CONTENT_WIDTH / 3;
const DETAILS_WIDTH = 232;
const GRADE_X = MARGIN + DETAILS_WIDTH + 16;
const GRADE_PITCH = 21;
const GRADE_SIZE = 11;
const REMARK_X = GRADE_X + VIVA_GRADE_SCALE.length * GRADE_PITCH + 5;
const LINE_HEIGHT = 12;
const BLACK = rgb(0, 0, 0);

export async function createVivaMarkingPdf(
  roundName: string,
  schedules: VivaScheduleDto[],
  panels: VivaPanelDto[],
  examiners: VivaExaminerOption[],
  teamsById: ReadonlyMap<string, VivaTeamOption>
) {
  const panelsById = new Map(panels.map((panel) => [panel.id, panel]));
  const examinersById = new Map(examiners.map((examiner) => [examiner.id, examiner]));
  const byPanel = new Map<VivaPanelDto, VivaScheduleDto[]>();
  for (const schedule of schedules.filter(({ phase }) => phase !== 'cancelled')
    .sort((first, second) => first.scheduledAt.localeCompare(second.scheduledAt))) {
    const panel = panelsById.get(schedule.panelId);
    if (!panel?.panelAdminId) throw new Error('A scheduled Viva is missing its panel admin.');
    const assigned = byPanel.get(panel) ?? [];
    assigned.push(schedule);
    byPanel.set(panel, assigned);
  }

  const pdf = await PDFDocument.create();
  pdf.setTitle('Viva marking sheets');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const heading = wrapLine(bold, `Viva marking sheet | ${roundName}`, CONTENT_WIDTH, 14);

  for (const [panel, sessions] of byPanel) {
    const admin = examinersById.get(panel.panelAdminId)?.name || 'Unavailable';
    const rooms = sessions.map((session) => session.locationLabel || panel.locationLabel || 'To be assigned');
    const hasMultipleRooms = new Set(rooms).size > 1;
    const adminLines = wrapLine(bold, `Panel admin: ${admin}`, HEADER_COLUMN_WIDTH - 10, 10.5);
    const roomLines = wrapLine(bold, `Room: ${hasMultipleRooms ? 'See sessions' : rooms[0]}`, HEADER_COLUMN_WIDTH, 10.5);
    const members = panel.examinerIds
      .filter((id) => id !== panel.panelAdminId)
      .map((id) => examinersById.get(id)?.name)
      .filter(Boolean)
      .join(', ');
    let page: PDFPage | undefined;
    let pageNumber = 0;
    let y = 0;

    for (const [index, schedule] of sessions.entries()) {
      const team = teamsById.get(schedule.projectId);
      const title = wrapLine(bold, `${index + 1}. ${team?.title || schedule.projectId}`, DETAILS_WIDTH, 10.5);
      const details = [
        time.formatRange(new Date(schedule.scheduledAt), new Date(schedule.vivaEndsAt)),
        hasMultipleRooms ? `Room: ${rooms[index]}` : '',
        team?.members.map(({ rollNo, name }) => rollNo || name).join(', ') || '',
      ].flatMap((line) => line ? wrapLine(regular, line, DETAILS_WIDTH, 9.5) : []);
      const height = Math.max(42, 6 + (title.length + details.length) * LINE_HEIGHT);

      if (!page || y - height < MARGIN) {
        page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
        pageNumber += 1;
        y = PAGE_HEIGHT - MARGIN - 12;
        for (const line of heading) {
          page.drawText(line, { x: MARGIN, y, font: bold, size: 14 });
          y -= 16;
        }
        y -= 4;
        for (const [lineIndex, line] of adminLines.entries()) {
          page.drawText(line, { x: MARGIN, y: y - lineIndex * LINE_HEIGHT, font: bold, size: 10.5 });
        }
        for (const [lineIndex, line] of roomLines.entries()) {
          page.drawText(line, {
            x: (PAGE_WIDTH - bold.widthOfTextAtSize(line, 10.5)) / 2,
            y: y - lineIndex * LINE_HEIGHT, font: bold, size: 10.5,
          });
        }
        const pageLabel = `Page ${pageNumber}`;
        page.drawText(pageLabel, {
          x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(pageLabel, 9),
          y, font: regular, size: 9,
        });

        y -= Math.max(adminLines.length, roomLines.length) * LINE_HEIGHT;
        if (index === 0 && members) {
          for (const line of wrapLine(regular, `Panel members: ${members}`, CONTENT_WIDTH, 9.5)) {
            page.drawText(line, { x: MARGIN, y, font: regular, size: 9.5 });
            y -= LINE_HEIGHT;
          }
        }
        y -= 9;
        page.drawText('Session', { x: MARGIN, y, font: bold, size: 9 });
        page.drawText('Remarks', { x: REMARK_X, y, font: bold, size: 9 });
        for (const [gradeIndex, { grade }] of VIVA_GRADE_SCALE.entries()) {
          const center = GRADE_X + gradeIndex * GRADE_PITCH + GRADE_SIZE / 2;
          page.drawText(grade, { x: center - bold.widthOfTextAtSize(grade, 9) / 2, y, font: bold, size: 9 });
        }
        y -= 6;
        page.drawLine({
          start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 0.7, color: BLACK,
        });
      }

      for (const [lineIndex, line] of title.entries()) {
        page.drawText(line, { x: MARGIN, y: y - 12 - lineIndex * LINE_HEIGHT, font: bold, size: 10.5 });
      }
      for (const [lineIndex, line] of details.entries()) {
        page.drawText(line, {
          x: MARGIN, y: y - 12 - (title.length + lineIndex) * LINE_HEIGHT, font: regular, size: 9.5,
        });
      }
      page.drawRectangle({
        x: REMARK_X, y: y - height + 4, width: PAGE_WIDTH - MARGIN - REMARK_X, height: height - 8,
        borderColor: BLACK, borderWidth: 0.65,
      });
      for (const [gradeIndex] of VIVA_GRADE_SCALE.entries()) {
        page.drawRectangle({
          x: GRADE_X + gradeIndex * GRADE_PITCH, y: y - (height + GRADE_SIZE) / 2,
          width: GRADE_SIZE, height: GRADE_SIZE, borderColor: BLACK, borderWidth: 0.65,
        });
      }
      y -= height;
      page.drawLine({
        start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 0.35, color: BLACK,
      });
    }
  }

  const bytes = await pdf.save({ objectsPerTick: 1000 });
  return new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' });
}
