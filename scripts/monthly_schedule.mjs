import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { suggestedIssue } from '../app/lib/issue_number.mjs';
import { previousMonthRange } from './report_month.mjs';

// 매달 예약 실행(.github/workflows/monthly-schedule.yml)이 오늘 무엇을 할지 정한다.
//
// 예약은 한국 시간 1~4일 저녁에 돈다. 1~3일은 지난달 보고서를 시도하는 날이고 4일은 확인만 하는 날이다.
//   skip   지난달 보고서가 이미 발행돼 있다. 아무것도 시작하지 않는다.
//   start  collect-company-signals 를 auto_publish 로 시작한다. 판정이 끝나면 그 워크플로가 발행을 잇는다.
//          무료 한도는 하루 단위라, 1일에 한도로 멈춘 실행은 2일·3일 실행이 같은 기간으로 이어 받는다.
//   fail   사람이 봐야 한다. 호수를 정할 수 없거나, 사흘을 시도하고도 발행되지 않았다.
//
// 시작한 실행(collect·publish)은 GITHUB_TOKEN 이 만든 것이라 실패해도 아무에게도 메일이 가지 않는다.
// 예약 실행 자체가 실패해야 예약을 만든 사람에게 알림이 가므로, 4일의 확인은 그 알림을 내는 자리다.
export const LAST_ATTEMPT_DAY = 3;

// 발행 단계가 두 PDF 를 만든 뒤에만 커밋하는 파일이다(publish-report.yml REPORT_COMMIT_FILES).
// 여기 적힌 기간이 곧 마지막으로 발행한 달이다. 대시보드(app/api/signals/route.js)도 같은 파일로 호수를 짐작한다.
export const PUBLISHED_SUMMARY_FILE = 'outputs/latest_ai_summary_summary.json';

const REPORT_TIME_ZONE = 'Asia/Seoul';

// 지금이 한국에서 며칠인지. 예약이 늦게 시작해 UTC 로는 3일, 한국으로는 4일일 수 있다.
// 지난달이 언제인지도 한국 시간으로 정하므로(report_month.mjs) 날짜도 같은 기준으로 본다.
export function dayInSeoul(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_TIME_ZONE, day: 'numeric' }).formatToParts(now);
  return Number(parts.find(part => part.type === 'day').value);
}

// published: 마지막으로 발행한 보고서의 { issue_number, period }. 없으면 null.
// manual: 사람이 이 워크플로를 직접 돌렸다. 날짜와 상관없이 시도한다.
export function monthlyRunPlan({ published = null, now = new Date(), manual = false } = {}) {
  const { from_date, to_date } = previousMonthRange(now);
  const period = { from_date, to_date };
  const label = `${from_date}..${to_date}`;
  const publishedPeriod = published?.period || null;
  if (publishedPeriod?.from_date === from_date && publishedPeriod?.to_date === to_date) {
    return { action: 'skip', period, issue_number: String(published.issue_number || '').replace(/[^\d]/g, ''),
      message: `The report for ${label} is already published (issue ${published.issue_number}). Nothing to start.` };
  }
  // 마지막 발행이 바로 앞 달일 때만 하나 더한 호수를 쓴다. 한 달을 건너뛰었으면 호수를 짐작하지 않는다
  // (app/lib/issue_number.mjs: 호수가 달마다 하나씩 늘지만은 않았다).
  const issue = suggestedIssue(published, from_date);
  if (!issue) {
    const last = publishedPeriod?.from_date
      ? `the last published report is issue ${published.issue_number} for ${publishedPeriod.from_date}..${publishedPeriod.to_date}`
      : `${PUBLISHED_SUMMARY_FILE} names no published report`;
    return { action: 'fail', period, issue_number: '',
      message: `Cannot work out the issue number for ${label}: ${last}. Run collect-company-signals by hand with issue_number and auto_publish.` };
  }
  if (!manual && dayInSeoul(now) > LAST_ATTEMPT_DAY) {
    return { action: 'fail', period, issue_number: issue,
      message: `The report for ${label} (issue ${issue}) is still not published after the scheduled attempts on days 1-${LAST_ATTEMPT_DAY}. `
        + 'Check the latest collect-company-signals and publish-report runs, then run the dashboard button or the workflow again for the same dates.' };
  }
  return { action: 'start', period, issue_number: issue,
    message: `Starting collect-company-signals for ${label} as issue ${issue}, with publish-report to follow.` };
}

export async function readPublished(file = PUBLISHED_SUMMARY_FILE) {
  let summary;
  try {
    summary = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  return summary?.issue_number ? { issue_number: summary.issue_number, period: summary.period || null } : null;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--github-output')) {
    throw new Error('Usage: node scripts/monthly_schedule.mjs [--github-output]');
  }
  const plan = monthlyRunPlan({ published: await readPublished(), manual: process.env.SCHEDULE_MANUAL === 'true' });
  if (args[0] === '--github-output') {
    if (!process.env.GITHUB_OUTPUT) throw new Error('GITHUB_OUTPUT is required');
    await fs.appendFile(process.env.GITHUB_OUTPUT,
      `action=${plan.action}\nfrom_date=${plan.period.from_date}\nto_date=${plan.period.to_date}\nissue_number=${plan.issue_number}\n`);
  }
  if (plan.action === 'fail') {
    console.log(`::error::${plan.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`::notice::${plan.message}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
