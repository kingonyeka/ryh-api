import PDFDocument from 'pdfkit';
import type { Profile } from './profile';

const NAVY = '#24224A';
const ORANGE = '#E8541B';
const GREY = '#6B6A80';
const LINE = '#E4E3EE';
const LEVEL_COLOURS: Record<string, string> = {
  high: '#C0392B',
  notable: '#B9770E',
  mild: '#5B6B7A',
  low: '#2E7D4F',
};

export interface ProfilePdfInput {
  profile: Profile;
  reference: string;
  fullName: string | null;
  createdAt: Date;
}

const formatDate = (date: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);

/** "4.5 / 5" */
const outOfFive = (score: number | null) => (score === null ? '-' : `${score} / 5`);
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The assessment summary as a PDF ("Download PDF" and the "Email my profile" attachment).
 * Built on our own server with pdfkit and its built-in fonts: nothing leaves the service.
 */
export function renderProfilePdf({
  profile,
  reference,
  fullName,
  createdAt,
}: ProfilePdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 50, bottom: 70, left: 50, right: 50 },
    bufferPages: true,
    info: {
      Title: 'Your assessment summary',
      Author: 'Reclaim Your Health',
      Subject: 'Metabolic-Weight Profile',
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;

  const header = () => {
    doc.rect(0, 0, doc.page.width, 6).fill(ORANGE);
    doc.fillColor(ORANGE).font('Helvetica-Bold').fontSize(16).text('reclaim', left, 30);
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(7).text('YOUR HEALTH', left, 48);
    doc
      .fillColor(ORANGE)
      .font('Helvetica')
      .fontSize(8)
      .text('Health assessment summary', left, 32, { width, align: 'right' });
    doc.fillColor(GREY).text(`Ref ${reference}`, left, 44, { width, align: 'right' });
    doc.moveDown(2);
    doc.y = 80;
  };
  const sectionTitle = (n: number, title: string) => {
    doc.moveDown(0.8);
    doc.fillColor(ORANGE).font('Helvetica-Bold').fontSize(10).text(`${n}`, left, doc.y, {
      continued: true,
    });
    doc.fillColor(NAVY).text(`   ${title}`);
    doc.moveDown(0.4);
  };
  const row = (cells: { text: string; width: number; colour?: string; bold?: boolean }[]) => {
    const y = doc.y;
    let x = left;
    let height = 0;
    for (const cell of cells) {
      doc
        .font(cell.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9)
        .fillColor(cell.colour ?? NAVY);
      const h = doc.heightOfString(cell.text, { width: cell.width - 8 });
      doc.text(cell.text, x, y, { width: cell.width - 8 });
      height = Math.max(height, h);
      x += cell.width;
    }
    doc.y = y + height + 6;
    doc
      .moveTo(left, doc.y - 3)
      .lineTo(left + width, doc.y - 3)
      .strokeColor(LINE)
      .lineWidth(0.5)
      .stroke();
  };

  header();
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(22).text('Your assessment summary', left);
  doc
    .fillColor(GREY)
    .font('Helvetica')
    .fontSize(10)
    .text(
      profile.stage === 'complete'
        ? 'Your answers and what they show, reviewed with Dr. Dieter.'
        : 'What your answers show. Not yet reviewed by a doctor.',
    );
  doc.moveDown(1);

  const meta = [
    ['Patient', fullName ?? 'Not given'],
    ['Age', profile.measurements.age ? String(profile.measurements.age) : '-'],
    ['Date', formatDate(createdAt)],
    ['Assessment', `${profile.answered} of ${profile.total} answered`],
  ];
  const metaY = doc.y;
  meta.forEach(([label, value], i) => {
    const x = left + (width / 4) * i;
    doc.fillColor(GREY).font('Helvetica').fontSize(8).text(label!, x, metaY);
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(value!, x, metaY + 12, { width: width / 4 - 8 });
  });
  doc.y = metaY + 36;

  if (profile.stage === 'preliminary') {
    const boxY = doc.y;
    doc.rect(left, boxY, width, 34).fill('#FFF4DC');
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text('Not yet reviewed by Dr. Dieter', left + 10, boxY + 7);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(GREY)
      .text(
        'Book a consultation to add his review, your measurements and a personal plan to this report.',
        left + 10,
        boxY + 19,
        { width: width - 20 },
      );
    doc.y = boxY + 42;
  }
  for (const banner of profile.banners) {
    const boxY = doc.y + 4;
    doc.rect(left, boxY, width, 34).fill('#FDEDE6');
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(banner.title, left + 10, boxY + 7);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(GREY)
      .text(banner.text, left + 10, boxY + 19, { width: width - 20 });
    doc.y = boxY + 42;
  }

  sectionTitle(1, 'Your result');
  const resultY = doc.y;
  doc
    .fillColor(ORANGE)
    .font('Helvetica-Bold')
    .fontSize(30)
    .text(String(profile.score), left, resultY, { width: 60, align: 'center' });
  doc
    .fillColor(GREY)
    .font('Helvetica')
    .fontSize(8)
    .text(`of ${profile.maxScore}`, left, resultY + 32, { width: 60, align: 'center' });
  doc
    .fillColor(ORANGE)
    .font('Helvetica-Bold')
    .fontSize(8)
    .text(`YOUR LEVEL · ${profile.level.label.toUpperCase()}`, left + 75, resultY);
  doc
    .fillColor(NAVY)
    .fontSize(12)
    .text(profile.level.title, left + 75, resultY + 12);
  doc
    .fillColor(GREY)
    .font('Helvetica')
    .fontSize(9)
    .text(profile.level.summary, left + 75, doc.y + 2, { width: width - 75 });
  doc.y = Math.max(doc.y, resultY + 48) + 6;
  doc
    .fillColor(GREY)
    .fontSize(8)
    .text(`Scale: ${profile.scale.map((l) => `${l.label} ${l.min}-${l.max}`).join(' · ')}`, left);

  sectionTitle(2, 'What stands out');
  row([
    { text: 'Driver', width: width * 0.5, colour: GREY },
    { text: 'Score', width: width * 0.25, colour: GREY },
    { text: 'Level', width: width * 0.25, colour: GREY },
  ]);
  for (const driver of profile.drivers) {
    row([
      { text: driver.label, width: width * 0.5 },
      { text: outOfFive(driver.score), width: width * 0.25 },
      {
        text: driver.level ? capitalise(driver.level) : 'After your call',
        width: width * 0.25,
        colour: driver.level ? LEVEL_COLOURS[driver.level] : GREY,
        bold: Boolean(driver.level),
      },
    ]);
  }
  doc.moveDown(0.3);
  doc.fillColor(NAVY).font('Helvetica').fontSize(9).text(profile.standsOut.headline, left);

  sectionTitle(3, 'Your answers');
  for (const section of profile.summary) {
    row([
      { text: section.title, width: width * 0.28, colour: GREY },
      { text: section.lines.join(' · '), width: width * 0.72, bold: true },
    ]);
  }

  sectionTitle(4, 'Your goal & readiness');
  row([
    { text: 'Primary goal', width: width * 0.28, colour: GREY },
    { text: profile.primaryGoal?.label ?? 'Not answered', width: width * 0.72, bold: true },
  ]);
  row([
    { text: 'Readiness', width: width * 0.28, colour: GREY },
    {
      text: profile.readiness
        ? `${profile.readiness.label} · ${profile.readiness.score} of 5`
        : 'Asked during your consultation',
      width: width * 0.72,
      bold: true,
    },
  ]);

  sectionTitle(5, 'Your recommended next step');
  const primary = profile.recommendation.primary;
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(11).text(primary.title, left);
  doc.fillColor(GREY).font('Helvetica').fontSize(9).text(primary.blurb, left, doc.y, { width });
  for (const reason of primary.reasons) {
    doc
      .fillColor(NAVY)
      .fontSize(9)
      .text(`•  ${reason}`, left + 8, doc.y + 2, { width: width - 8 });
  }

  if (profile.stage === 'preliminary') {
    doc.moveDown(1);
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text('Added after your consultation', left);
    doc
      .fillColor(GREY)
      .font('Helvetica')
      .fontSize(9)
      .text(
        "Dr. Dieter's review of your drivers · your measurements and safe targets · a personal plan for food, movement and sleep · your next step, confirmed.",
        left,
        doc.y,
        { width },
      );
  }

  // Footer on every page: the disclaimer and page numbers (below the bottom margin).
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 52;
    doc
      .moveTo(left, y - 6)
      .lineTo(left + width, y - 6)
      .strokeColor(LINE)
      .lineWidth(0.5)
      .stroke();
    doc
      .fillColor(GREY)
      .font('Helvetica')
      .fontSize(7)
      .text(
        'An educational profile from your answers. It is not a diagnosis or a prescription. Talk to your doctor before changing any medication. In an emergency, call your local emergency number.',
        left,
        y,
        { width: width - 70 },
      );
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, left + width - 60, y, {
      width: 60,
      align: 'right',
    });
    doc.page.margins.bottom = bottom;
  }

  doc.end();
  return done;
}
