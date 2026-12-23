#!/usr/bin/env node
// Daily operator-run payout-failure scan (mechanism, not traction).
// Read-only Horizon mainnet scan classifying recent failures by RAW result
// code family: payment / path-payment / create-account failures are
// separated from trading-offer failures (manageSellOffer*/manageBuyOffer*
// underfunded is trading, not payout pain — 23 Dec 2026 correction: an
// earlier version counted every op_underfunded as payout-relevant).
// Run by .github/workflows/daily-scan.yml; results publish to the
// `daily-scan` branch. Labelled operator-run everywhere: this proves the
// mechanism runs daily on live mainnet state — it is NOT user traction,
// NOT a customer pilot, and NOT independent validation. So far there is
// exactly one successful workflow result; multi-day consistency is not
// yet proven.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { scanRecent, payoutBreakdown, PAYOUT_CLASSES, PAYOUT_DEFINITION } from '../src/index.mjs';

export const SCAN_LABEL = 'operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation';
export { PAYOUT_CLASSES, PAYOUT_DEFINITION };

export function summarizeScan(scan, generatedAt = new Date().toISOString(),
  source = 'operator local run') {
  // Source is part of the record (23 Dec 2026 audit): the scheduled
  // GitHub Actions workflow result and an operator local re-run are
  // different evidence and must never be presented as each other.
  // Payout numbers are ALWAYS derived from the raw-code histogram with the
  // explicit family filter — never from the unfiltered op_* class totals,
  // which mix trading-offer underfunded into op_underfunded.
  const payout = scan.payout ?? payoutBreakdown(scan.rawCodes || {});
  return { label: SCAN_LABEL, source, generatedAt, scanned: scan.scanned,
    failedTransactions: scan.failedTransactions, failureRate: scan.failureRate,
    ledgerRange: scan.ledgerRange, timeRange: scan.timeRange,
    paymentFamilyFailures: scan.paymentFamilyFailures,
    payoutDefinition: PAYOUT_DEFINITION,
    payoutRelevant: payout.byClass, payoutRelevantTotal: payout.total,
    failureFamilies: payout.byFamily,
    tradingOfferFailures: payout.tradingOfferFailures,
    tradingOfferUnderfundedExcluded: payout.tradingOfferUnderfunded,
    failureClasses: scan.failureClasses, rawCodes: scan.rawCodes };
}

export function scanMarkdown(s, history = []) {
  const fam = s.failureFamilies || {};
  const lines = [
    '# SettleBack daily payout-failure scan', '',
    `> ${SCAN_LABEL}.`, '',
    `- Source: **${s.source || 'operator local run'}**`,
    `- Generated: ${s.generatedAt}`,
    `- Window: ledgers ${s.ledgerRange?.[0]}–${s.ledgerRange?.[1]} (${s.timeRange?.[0]} → ${s.timeRange?.[1]})`,
    `- Scanned: **${s.scanned.toLocaleString('en-US')} mainnet transactions** · failed: **${s.failedTransactions.toLocaleString('en-US')}** (${(s.failureRate * 100).toFixed(2)}%)`,
    `- Payment + path-payment operation failures: ${s.paymentFamilyFailures.toLocaleString('en-US')}`,
    `- Payout-relevant failures (filtered, definition below): **${s.payoutRelevantTotal}**`,
    `- Trading-offer failures excluded from that number: ${s.tradingOfferFailures} (of which underfunded: ${s.tradingOfferUnderfundedExcluded})`, '',
    `Definition: ${s.payoutDefinition}.`, '',
    '| payout class (payment/path-payment/create-account only) | count |', '|---|---|',
    ...PAYOUT_CLASSES.map(c => `| ${c} | ${s.payoutRelevant[c]} |`),
    '', '| failure family (raw result code) | count |', '|---|---|',
    ...Object.entries(fam).sort((a, b) => b[1] - a[1]).map(([f, n]) => `| ${f} | ${n} |`),
    '', 'Honest scope: most mainnet failures are trading-bot slippage guards',
    '(`op_under_destmin` / `op_over_sendmax`) and trading-offer failures;',
    'those are counted in the failure rate but are not payout pain and are',
    'not claimed as such. Correction (23 Dec 2026): an earlier version of',
    'this scan counted every `op_underfunded` — including trading-offer',
    'underfunded — as payout-relevant; the filtered definition above',
    'replaces those numbers wherever they were published.',
    'Consistency, stated plainly: so far there is exactly one successful',
    'daily-scan workflow result; multi-day consistency is not yet proven.',
    'An operator local re-run is labelled as such in the history below and',
    'is not a workflow result. Canonical daily results publish to the',
    '`daily-scan` branch; the copy on `main` is a dated snapshot.', '',
    'Reproduce: `node scripts/daily-scan.mjs` · pilot kit: `npm run pilot` · evidence: `npm run reproduce`', ''];
  if (history.length > 1) {
    lines.push('## History (operator-run)', '', '| generated (UTC) | source | scanned | failed | payout-relevant (filtered) |', '|---|---|---|---|---|',
      ...history.slice(-14).map(h => `| ${h.generatedAt} | ${h.source || 'operator local run'} | ${h.scanned} | ${h.failedTransactions} | ${h.payoutRelevantTotal} |`), '');
  }
  if (s.correction) lines.push(`Correction: ${s.correction}`, '');
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pages = Number(process.argv[2] || 25); // 25 × 200 = 5,000 transactions
  const summary = summarizeScan(await scanRecent({ pages }), new Date().toISOString(),
    process.env.SETTLEBACK_SCAN_SOURCE || 'operator local run');
  mkdirSync('data', { recursive: true }); mkdirSync('docs', { recursive: true });
  const histPath = 'data/daily-scan-history.json';
  const history = existsSync(histPath) ? JSON.parse(readFileSync(histPath, 'utf8')) : [];
  history.push({ generatedAt: summary.generatedAt, source: summary.source, scanned: summary.scanned,
    failedTransactions: summary.failedTransactions, payoutRelevantTotal: summary.payoutRelevantTotal });
  writeFileSync('data/daily-scan.json', JSON.stringify(summary, null, 2));
  writeFileSync(histPath, JSON.stringify(history, null, 2));
  writeFileSync('docs/daily-scan.md', scanMarkdown(summary, history));
  console.log(JSON.stringify(summary, null, 2));
}
