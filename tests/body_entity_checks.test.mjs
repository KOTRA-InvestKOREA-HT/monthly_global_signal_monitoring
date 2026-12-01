// 본문으로 본 외부 기사의 대상 기업 여부, 질의 제외어, 본문 엔티티·로그인 화면, Google 날짜 출처, 수집 요약 지표(수집 v22).
// 사례는 2026-09 수집본에서 가져왔다. 빼는 쪽만이 아니라 남겨야 하는 실제 승인 기사도 함께 고정한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  bodyEntityReason, bodyQualitySummary, buildQuery, exportExternalFilter, extractArticleText, loginWallPage,
  parseRssOrAtom, queryExclusionClause, searchScreenSummary,
} from '../scripts/collect_company_signals.mjs';

const sourceConfig = JSON.parse(fs.readFileSync('config/company_sources.json', 'utf8'));
const companies = new Map(JSON.parse(fs.readFileSync('data/target_companies.json', 'utf8')).map((c) => [c.company, c]));
const company = (name) => companies.get(name);
const body = (text) => `${text} ${'Background paragraph about the market and the plant. '.repeat(6)}`;
const external = (title, content = '') => ({ source_type: 'fallback', title, content_text: content });
const reason = (row, name) => bodyEntityReason(row, company(name), sourceConfig);

test('body checks only name real companies and keep both Merck term lists together', () => {
  for (const [name, check] of Object.entries(sourceConfig.external_news_body_checks)) {
    assert.ok(companies.has(name), name);
    assert.deepEqual(Object.keys(check).filter((key) => !['case_sensitive', 'namesake_terms', 'identity_terms'].includes(key)), [], name);
    // 한쪽만 있으면 대상 기업 기사까지 동명으로 본다.
    assert.equal(Boolean(check.namesake_terms), Boolean(check.identity_terms), name);
  }
  for (const name of Object.keys(sourceConfig.external_news_query_exclusions)) assert.ok(companies.has(name), name);
});

test('external rows whose title and body never name the company are dropped, one mention is enough', () => {
  // 9월 3M 행으로 들어온 기사. 대소문자를 가리면 "£3m" 은 3M 이 아니다.
  assert.equal(reason(external('Kyoto Fusioneering invests up to £3m in UK fusion',
    body('The £3m investment supports breeder blanket work.')), '3M'), 'target_not_mentioned');
  assert.equal(reason(external('Film plant expansion announced', body('3M said the plant would add capacity.')), '3M'), '');
  // 본문에서 한 번만 나와도 남긴다. 9월에 승인된 Tata–JSR 포토레지스트 계약 기사가 이랬다.
  assert.equal(reason(external('Semicon India: Tata signs supply agreements',
    body('Tata signed agreements with JSR Corporation for photoresists for the Dholera plant.')), 'JSR'), '');
  // 기사가 줄여 부르는 이름(external_news_title_names)도 센다. Amkor 의 $12B 증설 기사는 "Amkor Technology" 를 쓰지 않았다.
  assert.equal(reason(external('Arizona packaging campus gets $12B expansion', body('Amkor will expand the Peoria campus.')),
    'Amkor Technology'), '');
  assert.equal(reason(external('Leonardo DRS to supply electric propulsion for KDDX destroyer',
    body('Leonardo DRS will supply the integrated power system.')), 'Airbus'), 'target_not_mentioned');
  // 본문이 없으면 보지 않는다. 제목은 후속 확인의 단서다.
  assert.equal(reason(external('Infineon to build $1.4B plant in Thailand - Reuters'), 'Infineon'), '');
  assert.equal(reason(external('Unrelated headline - Reuters'), 'Infineon'), '');
  // 공식 출처 행은 보지 않는다.
  assert.equal(reason({ source_type: 'official', title: 'x', content_text: body('nothing') }, '3M'), '');
});

test('Merck & Co articles are told apart from Merck KGaA ones by their body', () => {
  assert.equal(reason(external('The subcutaneous formulation of Keytruda has been approved',
    body('Merck said Keytruda (pembrolizumab) is now available as an injection.')), 'Merck'), 'same_name_context');
  assert.equal(reason(external('Merck opens Bengaluru semiconductor materials site',
    body('Merck KGaA, Darmstadt, Germany opened the site; MSD is a separate company.')), 'Merck'), '');
});

test('the export re-check drops body-level namesakes before judging and counts them', () => {
  const rows = [
    { company: 'Merck', ...external('Merck inks up to $2.13B deal with SciBrunch', body('Merck & Co. (MSD) gains rights to a KRAS inhibitor.')) },
    { company: 'Merck', ...external('Merck expands Darmstadt electronics plant', body('Merck KGaA will invest in Darmstadt.')) },
    { company: 'Merck', source_type: 'official', title: 'Official release', content_text: body('Merck KGaA release') },
  ];
  const result = exportExternalFilter(rows, [company('Merck')], sourceConfig);
  assert.deepEqual(result.rows.map((row) => row.title), ['Merck expands Darmstadt electronics plant', 'Official release']);
  assert.equal(result.noiseDropped.same_name_context, 1);
});

test('query exclusions are added to the Google query', () => {
  assert.equal(queryExclusionClause(company('DOW'), sourceConfig), ' -"Dow Jones" -"Department of War"');
  assert.equal(queryExclusionClause(company('Cognex'), sourceConfig), '');
  const range = { mode: 'explicit', fromDate: '2026-09-01', toDate: '2026-09-30' };
  assert.match(buildQuery(company('DOW'), range, sourceConfig), /\) -"Dow Jones" -"Department of War" after:2026-09-01 before:2026-10-01$/);
  // 설정을 넘기지 않으면 예전 질의와 같다.
  assert.doesNotMatch(buildQuery(company('DOW'), range), /-"/);
});

test('login and consent walls are recognised by address only', () => {
  assert.equal(loginWallPage('https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com%2Fproterial'), true);
  assert.equal(loginWallPage('https://consent.yahoo.com/v2/collectConsent?sessionId=1'), true);
  assert.equal(loginWallPage('https://example.com/login?next=/news/1'), true);
  assert.equal(loginWallPage('https://www.facebook.com/proterial/posts/1'), false);
  assert.equal(loginWallPage('https://www.northernminer.com/subscribe-login/?redirect=/news/a'), false);
  assert.equal(loginWallPage('not a url'), false);
});

test('named HTML entities in article bodies are decoded', () => {
  const html = `<html><body><article><h1>Plant opens</h1><p>The company&rsquo;s new plant&nbsp;opened today in
    Ulsan &ndash; a ${'long paragraph about the investment and its capacity '.repeat(6)}</p></article></body></html>`;
  const text = extractArticleText(html);
  assert.match(text, /company’s new plant opened/);
  assert.doesNotMatch(text, /&[a-z]+;/);
});

test('Google News dates are labelled aggregator_feed, official feed dates stay feed', () => {
  const xml = `<rss><channel><item><title>Plant opens - Example</title><link>https://news.google.com/rss/articles/x</link>
    <pubDate>Mon, 14 Sep 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
  const [google] = parseRssOrAtom(xml, { target_no: 1, company: 'Example' }, '2026-10-01T00:00:00Z',
    'google_news_rss', 'q', 'Google News');
  assert.equal(google.published_at_source, 'aggregator_feed');
  assert.equal(google.published_at_status, 'confirmed');
  const [official] = parseRssOrAtom(xml, { target_no: 1, company: 'Example' }, '2026-10-01T00:00:00Z',
    'official_feeds', 'https://example.com/rss', 'Example');
  assert.equal(official.published_at_source, 'feed');
});

test('search counts and body quality are summarised without rejecting anything', () => {
  const screen = searchScreenSummary([{ fallback_found: 6, fallback_search: { rss_items: 100, in_period: 30, screened: 20 } },
    { fallback_found: 2, fallback_search: { rss_items: 5, in_period: 3, screened: 2 } }]);
  assert.equal(screen.fallback.max_rss_items, 100);
  assert.equal(screen.fallback.in_period, 33);
  assert.equal(screen.fallback_cut_by_source_cap, 14);
  const long = (text) => `${text} ${'More text in the body of this release. '.repeat(8)}`;
  const rows = [
    { company: 'A', source_type: 'official', title: 'Plant opens in Ulsan today', content_text: long('Plant opens in Ulsan today. Details.'), url: 'u1' },
    { company: 'A', source_type: 'official', title: 'Annual report', content_text: long('Same annual report text &nbsp; repeated'), content_source_url: 'p1', url: 'u2' },
    { company: 'A', source_type: 'official', title: 'Annual report (PDF)', content_text: long('Same annual report text &nbsp; repeated'), content_source_url: 'p2', url: 'u3' },
    { company: 'A', source_type: 'fallback', title: 'Blocked', content_text: '', published_at_source: 'aggregator_feed', url: 'u4' },
    { company: 'A', source_type: 'fallback', title: 'Wall', content_text: '', content_fetch_status: 'unextractable_login_wall', url: 'u5' },
  ];
  const quality = bodyQualitySummary(rows);
  assert.equal(quality.body_rows, 3);
  assert.equal(quality.raw_entity_body_rows, 2);
  assert.equal(quality.cross_url_duplicate_body_rows, 2);
  assert.equal(quality.login_wall_rows, 1);
  assert.equal(quality.external_no_body_rows, 2);
  assert.equal(quality.google_date_only_rows, 1);
});
