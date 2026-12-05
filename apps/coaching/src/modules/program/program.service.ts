import { and, asc, eq } from 'drizzle-orm';
import { badRequest, notFound } from '@ryh/http';
import {
  assignments,
  programWeeks,
  quizzes,
  type AssignmentQuestion,
  type Lesson,
  type QuizQuestion,
} from '../../db/schema';
import { loadProgram, type Ctx } from '../../shared/context';
import { fileView, storeFile, STAFF_KINDS } from '../../storage/private-files';

export interface WeekInput {
  title?: string | undefined;
  summary?: string | undefined;
  lessons?: { title: string; minutes: number; videoId?: string | null | undefined }[] | undefined;
}

export interface AssignmentInput {
  title: string;
  instructions: string;
  questions: { key?: string | undefined; prompt: string }[];
  lookFor: string[];
  minutes: number;
}

export interface QuizInput {
  title: string;
  passPercent: number;
  questions: {
    key?: string | undefined;
    prompt: string;
    options: { key?: string | undefined; text: string }[];
    answer: number;
    explanation: string;
  }[];
}

const KEYS = 'abcdefghijklmnopqrstuvwxyz';

/** The program's content, set up by staff: weekly topics, lessons, resources, assignments and quizzes. */
export class ProgramService {
  constructor(private readonly ctx: Ctx) {}

  private async week(programId: string, week: number) {
    const row = await this.ctx.db.query.programWeeks.findFirst({
      where: and(eq(programWeeks.programId, programId), eq(programWeeks.week, week)),
    });
    if (!row) throw notFound('No such week', 'week_not_found');
    return row;
  }

  /** Everything, for the admin app's program editor. */
  async adminView() {
    const program = await loadProgram(this.ctx);
    const [weeks, assignmentRows, quizRows] = await Promise.all([
      this.ctx.db
        .select()
        .from(programWeeks)
        .where(eq(programWeeks.programId, program.id))
        .orderBy(asc(programWeeks.week)),
      this.ctx.db.select().from(assignments).where(eq(assignments.programId, program.id)),
      this.ctx.db.select().from(quizzes).where(eq(quizzes.programId, program.id)),
    ]);
    return {
      program,
      weeks: await Promise.all(
        weeks.map(async (w) => {
          const assignment = assignmentRows.find((a) => a.week === w.week);
          const quiz = quizRows.find((q) => q.week === w.week);
          return {
            week: w.week,
            title: w.title,
            summary: w.summary,
            lessons: w.lessons,
            resources: await Promise.all(w.resources.map((f) => fileView(this.ctx.files, f))),
            assignment: assignment
              ? {
                  ...assignment,
                  template: assignment.template
                    ? await fileView(this.ctx.files, assignment.template)
                    : null,
                }
              : null,
            quiz: quiz ?? null,
          };
        }),
      ),
    };
  }

  async updateWeek(week: number, input: WeekInput) {
    const program = await loadProgram(this.ctx);
    const row = await this.week(program.id, week);
    const lessons: Lesson[] | undefined = input.lessons?.map((l, i) => ({
      key: `l${i + 1}`,
      title: l.title,
      minutes: l.minutes,
      videoId: l.videoId ?? null,
    }));
    const [updated] = await this.ctx.db
      .update(programWeeks)
      .set({
        title: input.title ?? row.title,
        summary: input.summary ?? row.summary,
        lessons: lessons ?? row.lessons,
      })
      .where(and(eq(programWeeks.programId, program.id), eq(programWeeks.week, week)))
      .returning();
    return updated!;
  }

  /** A resource members can download that week ("Week 3 slides · PDF · 2.1 MB"). */
  async addResource(week: number, upload: { buffer: Buffer; originalname: string }) {
    const program = await loadProgram(this.ctx);
    const row = await this.week(program.id, week);
    const file = await storeFile(this.ctx.files, `resources/week-${week}`, upload, STAFF_KINDS);
    await this.ctx.db
      .update(programWeeks)
      .set({ resources: [...row.resources, file] })
      .where(and(eq(programWeeks.programId, program.id), eq(programWeeks.week, week)));
    return fileView(this.ctx.files, file);
  }

  async removeResource(week: number, fileId: string) {
    const program = await loadProgram(this.ctx);
    const row = await this.week(program.id, week);
    const file = row.resources.find((f) => f.id === fileId);
    if (!file) throw notFound('No such file', 'file_not_found');
    await this.ctx.db
      .update(programWeeks)
      .set({ resources: row.resources.filter((f) => f.id !== fileId) })
      .where(and(eq(programWeeks.programId, program.id), eq(programWeeks.week, week)));
    await this.ctx.files.delete(file.key).catch(() => undefined);
  }

  async setAssignment(week: number, input: AssignmentInput) {
    const program = await loadProgram(this.ctx);
    await this.week(program.id, week);
    const questions: AssignmentQuestion[] = input.questions.map((q, i) => ({
      key: q.key ?? `q${i + 1}`,
      prompt: q.prompt,
    }));
    if (new Set(questions.map((q) => q.key)).size !== questions.length) {
      throw badRequest('Each question needs its own key', undefined, 'duplicate_question_key');
    }
    const values = {
      title: input.title,
      instructions: input.instructions,
      questions,
      lookFor: input.lookFor,
      minutes: input.minutes,
    };
    const [row] = await this.ctx.db
      .insert(assignments)
      .values({ programId: program.id, week, ...values })
      .onConflictDoUpdate({ target: [assignments.programId, assignments.week], set: values })
      .returning();
    return row!;
  }

  /** The template members download ("Meal timing log template.pdf"). */
  async setAssignmentTemplate(week: number, upload: { buffer: Buffer; originalname: string }) {
    const program = await loadProgram(this.ctx);
    const row = await this.ctx.db.query.assignments.findFirst({
      where: and(eq(assignments.programId, program.id), eq(assignments.week, week)),
    });
    if (!row) throw notFound('Add the assignment first', 'assignment_not_found');
    const file = await storeFile(this.ctx.files, `templates/week-${week}`, upload, STAFF_KINDS);
    await this.ctx.db.update(assignments).set({ template: file }).where(eq(assignments.id, row.id));
    if (row.template) await this.ctx.files.delete(row.template.key).catch(() => undefined);
    return fileView(this.ctx.files, file);
  }

  async setQuiz(week: number, input: QuizInput) {
    const program = await loadProgram(this.ctx);
    await this.week(program.id, week);
    const questions: QuizQuestion[] = input.questions.map((q, i) => {
      const options = q.options.map((o, j) => ({ key: o.key ?? KEYS[j]!, text: o.text }));
      const answer = options[q.answer];
      if (!answer) {
        throw badRequest(
          `Question ${i + 1}: the answer must be one of its options`,
          undefined,
          'answer_not_an_option',
        );
      }
      return {
        key: q.key ?? `q${i + 1}`,
        prompt: q.prompt,
        options,
        answer: answer.key,
        explanation: q.explanation,
      };
    });
    const values = { title: input.title, passPercent: input.passPercent, questions };
    const [row] = await this.ctx.db
      .insert(quizzes)
      .values({ programId: program.id, week, ...values })
      .onConflictDoUpdate({ target: [quizzes.programId, quizzes.week], set: values })
      .returning();
    return row!;
  }
}
