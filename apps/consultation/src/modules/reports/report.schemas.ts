import { z } from 'zod';
import { reportContentSchema } from './note-writer';

export const transcriptBody = z.object({
  /** Pasted text or a WebVTT file's contents. */
  text: z.string().trim().min(20, 'Paste the transcript').max(400_000),
});

export const notesBody = z.object({ clinicianNotes: z.string().max(20_000) });

export const editBody = z.object({
  content: reportContentSchema.optional(),
  privateNotes: z.string().max(20_000).optional(),
});

export const answersBody = z.object({
  answers: z
    .array(z.object({ questionKey: z.string().min(1), value: z.unknown() }))
    .min(1)
    .max(12),
});

export const queueQuery = z.object({
  status: z
    .enum(['awaiting_transcript', 'drafting', 'draft_ready', 'draft_failed', 'published'])
    .optional(),
});

export const reportParams = z.object({ id: z.uuid() });
