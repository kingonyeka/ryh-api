/** Escapes text for HTML, so a name like "<b>" shows as typed. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const firstName = (fullName: string | undefined) =>
  fullName?.trim().split(/\s+/)[0] || 'there';

export interface EmailParts {
  /** Shown before the email is opened, in most inboxes. */
  preheader: string;
  heading: string;
  /** Paragraphs of plain text (escaped for you). */
  paragraphs: string[];
  /** A big code, e.g. "048216". */
  code?: string;
  button?: { label: string; url: string };
  /** A box of details under the button, e.g. "Booking summary": When, Where, Paid. */
  summary?: { title: string; rows: [label: string, value: string][] };
  /** Small print under everything else. */
  footnote?: string;
}

const BRAND = '#e8562a';
const INK = '#26244d';

/**
 * The one email layout: simple, table-based HTML that renders in Gmail, Outlook and Apple Mail,
 * plus a plain-text version of the same content.
 */
export function renderEmail(parts: EmailParts): { html: string; text: string } {
  const paragraphs = parts.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:15px;line-height:22px;color:${INK}">${escapeHtml(p)}</p>`,
    )
    .join('');
  const code = parts.code
    ? `<p style="margin:8px 0 24px;font-size:32px;letter-spacing:8px;font-weight:700;color:${INK}">${escapeHtml(parts.code)}</p>`
    : '';
  const button = parts.button
    ? `<p style="margin:8px 0 24px"><a href="${escapeHtml(parts.button.url)}" style="display:inline-block;background:${BRAND};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:8px">${escapeHtml(parts.button.label)}</a></p>`
    : '';
  const summary = parts.summary
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;border:1px solid #e4e3ee;border-radius:8px"><tr><td colspan="2" style="padding:14px 16px 6px;font-size:14px;font-weight:700;color:${INK}">${escapeHtml(parts.summary.title)}</td></tr>${parts.summary.rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:6px 16px;font-size:14px;color:#6b6a85">${escapeHtml(label)}</td><td align="right" style="padding:6px 16px;font-size:14px;font-weight:600;color:${INK}">${escapeHtml(value)}</td></tr>`,
        )
        .join('')}<tr><td colspan="2" style="padding:0 0 8px"></td></tr></table>`
    : '';
  const footnote = parts.footnote
    ? `<p style="margin:16px 0 0;font-size:13px;line-height:19px;color:#6b6a85">${escapeHtml(parts.footnote)}</p>`
    : '';

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f3f2f8">
<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(parts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f8;padding:24px 0">
<tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;font-family:Arial,Helvetica,sans-serif">
<tr><td style="padding:24px 32px 0;font-size:18px;font-weight:700;color:${BRAND}">Reclaim Your Health</td></tr>
<tr><td style="padding:16px 32px 32px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:28px;color:${INK}">${escapeHtml(parts.heading)}</h1>
${paragraphs}${code}${button}${summary}${footnote}
</td></tr>
</table>
<p style="margin:16px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8a89a3">Reclaim Your Health · Questions? Message your consultation team.</p>
</td></tr></table>
</body></html>`;

  const text = [
    parts.heading,
    '',
    ...parts.paragraphs.flatMap((p) => [p, '']),
    ...(parts.code ? [parts.code, ''] : []),
    ...(parts.button ? [`${parts.button.label}: ${parts.button.url}`, ''] : []),
    ...(parts.summary
      ? [
          parts.summary.title,
          ...parts.summary.rows.map(([label, value]) => `${label}: ${value}`),
          '',
        ]
      : []),
    ...(parts.footnote ? [parts.footnote, ''] : []),
    'Reclaim Your Health · Questions? Message your consultation team.',
  ].join('\n');

  return { html, text };
}

/** "2026-12-01T10:00:00Z" → minutes from now, rounded, at least 1. */
export function minutesUntil(iso: string): number {
  return Math.max(Math.round((Date.parse(iso) - Date.now()) / 60_000), 1);
}
