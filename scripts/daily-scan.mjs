#!/usr/bin/env node
// Daily operator-run payout-failure scan (mechanism, not traction).
// Read-only Horizon mainnet scan classifying recent failures, with the
// payout-relevant classes separated from trading-bot slippage noise.
// Run by .github/workflows/daily-scan.yml; results publish to the
// `daily-scan` branch. Labelled operator-run everywhere: this proves the
// mechanism runs daily on live mainnet state — it is NOT user traction,
// NOT a customer pilot, and NOT independent validation.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { scanRecent } from '../src/index.mjs';

export const SCAN_LABEL = 'operator-run daily scan — NOT user traction, NOT a customer pilot, NOT independent validation';
export const PAYOUT_CLASSES = ['op_underfunded', 'op_no_destination', 'op_no_trust', 'op_line_full', 'op_not_authorized'];

export function summarizeScan(scan, generatedAt = new Date().toISOString()) {
  const payout = {};
  let payoutTotal = 0;
  // Payout classes live in failureClasses (op_* names); rawCodes are SDK names.
  for (const c of PAYOUT_CLASSES) { payout[c] = scan.failureClasses?.[c] ?? 0; payoutTotal += payout[c]; }
  return { label: SCAN_LABEL, generatedAt, scanned: scan.scanned,
    failedTransactions: scan.failedTransactions, failureRate: scan.failureRate,
    ledgerRange: scan.ledgerRange, timeRange: scan.timeRange,
    paymentFamilyFailures: scan.paymentFamilyFailures,
    payoutRelevant: payout, payoutRelevantTotal: payoutTotal,
    failureClasses: scan.failureClasses, rawCodes: scan.rawCodes };
}

export function scanMarkdown(s, history = []) {
  const lines = [
    '# SettleBack daily payout-failure scan', '',
    `> ${SCAN_LABEL}.`, '',
    `- Generated: ${s.generatedAt}`,
    `- Window: ledgers ${s.ledgerRange?.[0]}–${s.ledgerRange?.[1]} (${s.timeRange?.[0]} → ${s.timeRange?.[1]})`,
    `- Scanned: **${s.scanned.toLocaleString('en-US')} mainnet transactions** · failed: **${s.failedTransactions.toLocaleString('en-US')}** (${(s.failureRate * 100).toFixed(2)}%)`,
    `- Payment-family operation failures: ${s.paymentFamilyFailures.toLocaleString('en-US')}`,
    `- Payout-relevant failures (the operator pain SettleBack recovers): **${s.payoutRelevantTotal}**`, '',
    '| class | count |', '|---|---|',
    ...PAYOUT_CLASSES.map(c => `| ${c} | ${s.payoutRelevant[c]} |`),
    '', 'Honest scope: most mainnet failures are trading-bot slippage guards',
    '(`op_under_destmin` / `op_over_sendmax`); those are counted above in the',
    'failure rate but are not payout pain and are not claimed as such.', '',
    'Reproduce: `node scripts/daily-scan.mjs` · pilot kit: `npm run pilot` · evidence: `npm run reproduce`', ''];
  if (history.length > 1) {
    lines.push('## History (operator-run)', '', '| date (UTC) | scanned | failed | payout-relevant |', '|---|---|---|---|',
      ...history.slice(-14).map(h => `| ${h.generatedAt.slice(0, 10)} | ${h.scanned} | ${h.failedTransactions} | ${h.payoutRelevantTotal} |`), '');
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pages = Number(process.argv[2] || 25); // 25 × 200 = 5,000 transactions
  const summary = summarizeScan(await scanRecent({ pages }));
  mkdirSync('data', { recursive: true }); mkdirSync('docs', { recursive: true });
  const histPath = 'data/daily-scan-history.json';
  const history = existsSync(histPath) ? JSON.parse(readFileSync(histPath, 'utf8')) : [];
  history.push({ generatedAt: summary.generatedAt, scanned: summary.scanned,
    failedTransactions: summary.failedTransactions, payoutRelevantTotal: summary.payoutRelevantTotal });
  writeFileSync('data/daily-scan.json', JSON.stringify(summary, null, 2));
  writeFileSync(histPath, JSON.stringify(history, null, 2));
  writeFileSync('docs/daily-scan.md', scanMarkdown(summary, history));
  console.log(JSON.stringify(summary, null, 2));
}
