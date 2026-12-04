import PDFDocument from 'pdfkit';
import { OFFERS } from '../assessment/profile';
import type { ReportContent } from './note-writer';

const NAVY = '#24224A';
const ORANGE = '#E8541B';
const GREY = '#6B6A80';
const LINE = '#E4E3EE';

const AREA_LABELS: Record<string, string> = {
  nutrition: 'Food',
  activity: 'Movement',
  sleep: 'Sleep',
  stress: 'Stress',
  medical: 'With your doctor',
  other: 'Also',
};

/** "Sat, Dec 5, 2026" in the member's zone. */
export const formatVisitDate = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(date);

export interface ReportPdfInput {
  memberName: string;
  visitName: string;
  visitDate: Date;
  timeZone: string;
  reference: string;
  publishedAt: Date;
  content: ReportContent;
}

/** The consultation report as a PDF ("Share" and "Download"). Letter size, US audience. */
export function renderReportPdf(input: ReportPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: 56, bottom: 64, left: 56, right: 56 },
    bufferPages: true,
    info: { Title: `${input.visitName} report`, Author: 'Reclaim Your Health' },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks))),
  );
  const width = doc.page.width - 112;
  const { content } = input;

  const heading = (text: string) => {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc
      .moveDown(0.8)
      .fillColor(ORANGE)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(text.toUpperCase(), { characterSpacing: 1 });
    doc
      .moveTo(56, doc.y + 3)
      .lineTo(56 + width, doc.y + 3)
      .strokeColor(LINE)
      .stroke();
    doc.moveDown(0.6);
  };
  const item = (title: string, detail: string, tag?: string) => {
    if (doc.y > doc.page.height - 110) doc.addPage();
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(tag ? `${title}  ` : title, { continued: Boolean(tag) });
    if (tag) doc.fillColor(GREY).font('Helvetica').fontSize(9).text(tag);
    if (detail) doc.fillColor(NAVY).font('Helvetica').fontSize(10.5).text(detail, { width });
    doc.moveDown(0.5);
  };

  doc.fillColor(ORANGE).font('Helvetica-Bold').fontSize(10).text('RECLAIM YOUR HEALTH');
  doc.moveDown(0.4).fillColor(NAVY).fontSize(22).text('Your consultation report');
  doc
    .moveDown(0.2)
    .fillColor(GREY)
    .font('Helvetica')
    .fontSize(10)
    .text(
      `${input.memberName} · ${input.visitName} with Dr. Dieter · ${formatVisitDate(input.visitDate, input.timeZone)} · ${input.reference}`,
    );

  heading('Summary');
  doc.fillColor(NAVY).font('Helvetica').fontSize(11).text(content.summary, { width, lineGap: 2 });

  if (content.whatWeFound.length) {
    heading('What we found');
    for (const f of content.whatWeFound) item(f.title, f.detail);
  }
  if (content.plan.length) {
    heading('Your plan');
    for (const p of content.plan) item(p.title, p.detail, AREA_LABELS[p.area]);
  }
  if (content.nextSteps.length) {
    heading('Next steps');
    content.nextSteps.forEach((step, i) => {
      doc
        .fillColor(NAVY)
        .font('Helvetica')
        .fontSize(10.5)
        .text(`${i + 1}.  ${step}`, { width });
      doc.moveDown(0.3);
    });
  }
  if (content.recommendation.offerSlug !== 'none') {
    const offer = OFFERS[content.recommendation.offerSlug];
    heading("Dr. Dieter's recommendation");
    item(offer.title, content.recommendation.reason);
  }
  if (content.followUp) {
    heading('Follow-up');
    doc.fillColor(NAVY).font('Helvetica').fontSize(10.5).text(content.followUp, { width });
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(i);
    const y = doc.page.height - 48;
    doc
      .fillColor(GREY)
      .font('Helvetica')
      .fontSize(7.5)
      .text(
        `Educational guidance from your consultation, reviewed by Dr. Dieter. Not a diagnosis or a prescription: talk to your doctor before changing any medication. In an emergency, call 911. · Page ${i + 1} of ${pages.count}`,
        56,
        y,
        { width, lineBreak: true, height: 30 },
      );
  }
  doc.end();
  return done;
}
