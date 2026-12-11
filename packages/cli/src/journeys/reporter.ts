import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import type {
  Reporter,
  TestCase,
  TestResult,
  TestStep,
  FullResult,
  FullConfig,
  Suite,
} from 'playwright/types/testReporter';
import { journeyAttachmentSchema, type RunnerReport } from './contracts.js';

export default class JourneyReporter implements Reporter {
  private rootDir = '';
  onBegin(config: FullConfig, suite: Suite) {
    this.rootDir = config.rootDir;
    for (const test of suite.allTests())
      this.tests.set(test.id, this.entry(test));
  }
  private entry(test: TestCase): RunnerReport['tests'][number] {
    return {
      id: test.id,
      file: relative(process.cwd(), test.location.file).split('\\').join('/'),
      title: test.titlePath().slice(3).join(' › '),
      project: test.parent.project()?.name ?? '',
      expectedStatus: test.expectedStatus,
      attempts: [],
    };
  }
  private tests = new Map<string, RunnerReport['tests'][number]>();
  private assertions = new Map<TestResult, string[]>();
  private errors: string[] = [];
  onError(error: { message?: string }) {
    this.errors.push(error.message ?? 'Runner error');
  }
  onStepEnd(_test: TestCase, result: TestResult, step: TestStep) {
    const hasAssertion = (item: TestStep): boolean =>
      item.category === 'expect' || item.steps.some(hasAssertion);
    const hasError = (item: TestStep): boolean =>
      !!item.error || item.steps.some(hasError);
    if (
      step.category === 'test.step' &&
      !hasError(step) &&
      step.steps.some(hasAssertion)
    ) {
      const assertions = this.assertions.get(result) ?? [];
      assertions.push(step.title);
      this.assertions.set(result, assertions);
    }
  }
  onTestEnd(test: TestCase, result: TestResult) {
    const entry = this.tests.get(test.id) ?? this.entry(test);
    entry.expectedStatus = test.expectedStatus;
    const errors = result.errors.map((error) => error.message ?? 'Test error');
    const attachments = [];
    for (const attachment of result.attachments.filter(
      (item) => item.name === 'rrweb-journey',
    )) {
      try {
        if (!attachment.body)
          throw new Error('Use a JSON body for rrweb-journey attachments');
        attachments.push(
          journeyAttachmentSchema.parse(
            JSON.parse(attachment.body.toString('utf8')),
          ),
        );
      } catch (error) {
        errors.push(String(error));
      }
    }
    entry.attempts.push({
      retry: result.retry,
      status: result.status,
      assertions: this.assertions.get(result) ?? [],
      attachments,
      errors,
    });
    this.tests.set(test.id, entry);
  }
  onEnd(result: FullResult) {
    const output = process.env.RRWEB_JOURNEY_REPORT;
    if (!output) throw new Error('RRWEB_JOURNEY_REPORT missing');
    writeFileSync(
      output,
      JSON.stringify(
        {
          rootDir: this.rootDir,
          runId: process.env.RRWEB_JOURNEY_RUN_ID,
          commit: process.env.RRWEB_JOURNEY_COMMIT,
          status: result.status,
          errors: this.errors,
          tests: [...this.tests.values()],
        },
        null,
        2,
      ),
    );
  }
}
