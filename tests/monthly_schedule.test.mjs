import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { LAST_ATTEMPT_DAY, PUBLISHED_SUMMARY_FILE, dayInSeoul, monthlyRunPlan, readPublished } from '../scripts/monthly_schedule.mjs';

// 한국 시간 18:17 에 도는 예약 실행의 시각.
const at = day => new Date(`2027-01-${String(day).padStart(2, '0')}T09:17:00Z`);
const november = { issue_number: '6', period: { from_date: '2026-11-01', to_date: '2026-11-30' } };
const december = { issue_number: '7', period: { from_date: '2026-12-01', to_date: '2026-12-31' } };

test('days 1 to 3 start last month as the next issue', () => {
  for (const day of [1, 2, 3]) {
    const plan = monthlyRunPlan({ published: november, now: at(day) });
    assert.equal(plan.action, 'start', `day ${day}`);
    assert.deepEqual(plan.period, { from_date: '2026-12-01', to_date: '2026-12-31' });
    assert.equal(plan.issue_number, '7');
  }
});

test('a month that is already published starts nothing, on any day', () => {
  for (const day of [1, 2, 3, 4]) {
    const plan = monthlyRunPlan({ published: december, now: at(day) });
    assert.equal(plan.action, 'skip', `day ${day}`);
    assert.equal(plan.issue_number, '7');
  }
});

test('day 4 fails when the month is still unpublished, so the schedule owner is notified', () => {
  const plan = monthlyRunPlan({ published: november, now: at(4) });
  assert.equal(plan.action, 'fail');
  assert.match(plan.message, /2026-12-01\.\.2026-12-31 \(issue 7\) is still not published/);
  // 사람이 직접 돌리면 날짜와 상관없이 시도한다.
  assert.equal(monthlyRunPlan({ published: november, now: at(4), manual: true }).action, 'start');
  assert.equal(monthlyRunPlan({ published: november, now: at(20), manual: true }).action, 'start');
});

test('the day is read in Seoul: a run delayed past midnight there is day 4', () => {
  // UTC 1월 3일 15:30 = 한국 1월 4일 00:30.
  const late = new Date('2027-01-03T15:30:00Z');
  assert.equal(dayInSeoul(late), 4);
  assert.equal(monthlyRunPlan({ published: november, now: late }).action, 'fail');
  // UTC 12월 31일 15:30 = 한국 1월 1일 00:30. 지난달은 12월이다.
  const early = new Date('2026-12-31T15:30:00Z');
  assert.equal(dayInSeoul(early), 1);
  assert.deepEqual(monthlyRunPlan({ published: november, now: early }).period, { from_date: '2026-12-01', to_date: '2026-12-31' });
});

test('the issue number is not guessed across a gap or without a published report', () => {
  const october = { issue_number: '5', period: { from_date: '2026-10-01', to_date: '2026-10-31' } };
  const gap = monthlyRunPlan({ published: october, now: at(1) });
  assert.equal(gap.action, 'fail');
  assert.match(gap.message, /Cannot work out the issue number for 2026-12-01\.\.2026-12-31: the last published report is issue 5/);
  const none = monthlyRunPlan({ published: null, now: at(1) });
  assert.equal(none.action, 'fail');
  assert.match(none.message, /names no published report/);
  // 사람이 돌려도 호수는 짐작하지 않는다.
  assert.equal(monthlyRunPlan({ published: october, now: at(1), manual: true }).action, 'fail');
});

test('the published report is read from the file the publish stage commits', async () => {
  assert.equal(await readPublished('outputs/does-not-exist.json'), null);
  const published = await readPublished();
  assert.match(String(published.issue_number), /^\d+$/);
  assert.match(published.period.from_date, /^\d{4}-\d{2}-01$/);
  const publish = await fs.readFile('.github/workflows/publish-report.yml', 'utf8');
  assert.match(publish, /REPORT_COMMIT_FILES: outputs\/latest_\*\.json /);
  assert.match(PUBLISHED_SUMMARY_FILE, /^outputs\/latest_.+\.json$/);
});

test('the schedule runs the attempt days plus one check day and hands off to both stages', async () => {
  const text = (await fs.readFile('.github/workflows/monthly-schedule.yml', 'utf8')).replace(/\r\n/g, '\n');
  // UTC 09:17 은 한국 18:17 이라 두 시간대의 날짜가 같다.
  assert.match(text, new RegExp(`\\n {4}- cron: "17 9 1-${LAST_ATTEMPT_DAY + 1} \\* \\*"\\n`));
  assert.match(text, /permissions:\n\s+contents: read\n(?:\s+#[^\n]*\n)?\s+actions: write/);
  assert.match(text, /SCHEDULE_MANUAL: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/);
  assert.match(text, /if: \$\{\{ steps\.plan\.outputs\.action == 'start' \}\}/);
  // collect-company-signals 가 정의한 입력만 보낸다. 없는 입력을 보내면 GitHub 가 422 로 거절한다.
  const collect = (await fs.readFile('.github/workflows/collect-company-signals.yml', 'utf8')).replace(/\r\n/g, '\n');
  const block = collect.split('\n    inputs:\n')[1].split(/\n\S/)[0];
  const defined = [...block.matchAll(/^ {6}(\w+):$/gm)].map(match => match[1]);
  const start = text.split('gh workflow run collect-company-signals.yml')[1];
  const sent = [...start.matchAll(/-f (\w+)=/g)].map(match => match[1]);
  assert.deepEqual(sent, ['from_date', 'to_date', 'issue_number', 'auto_publish']);
  for (const name of sent) assert.ok(defined.includes(name), `collect-company-signals.yml does not define ${name}`);
  assert.match(start, /-f auto_publish=true/);
  // 두 단계 가운데 하나라도 돌고 있으면 시작하지 않는다.
  assert.match(text, /for workflow in collect-company-signals\.yml publish-report\.yml; do/);
});
