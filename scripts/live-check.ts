import { silentLogger } from '../backend/log';
import { BackendService } from '../backend/service';

/** Runs one real scan against the live APIs with an in-memory database and prints what came back. */
async function main() {
  const log = { ...silentLogger, warn: (m: string, e?: unknown) => console.log('  warn:', m, JSON.stringify(e)?.slice(0, 160)) };
  const service = new BackendService({ dataDir: ':memory:', fetch: (u, i) => fetch(u, i), log, emit: () => {} });
  await service.scanner.runNow();
  console.log('scan:', service.scanner.status.lastResult, 'error:', service.scanner.status.lastError);

  const args = process.argv.slice(2);
  for (const input of args.length ? args : ['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263']) {
    const a = await service.handle('token:analyze', { input });
    console.log('manual:', a.market.symbol, a.recommendation);
  }

  const d = await service.handle('dashboard:get', undefined);
  for (const a of d.opportunities) {
    const s = a.security;
    console.log(`\n${a.market.symbol} ${a.recommendation} conf=${a.confidence} score=${a.score} risk=${a.risk} trend=${a.trend} $${a.market.priceUsd} liq=${a.market.liquidityUsd}`);
    console.log(`   security=${s.status} [${s.sources}] top10=${s.top10Pct?.toFixed(1)} lp=${s.lpLockedPct?.toFixed(0)} candles=${a.technicals?.candles}`);
    console.log('  ', a.summary);
    console.log('  ', a.entry, '|', a.invalidation);
    for (const e of a.evidence) console.log('     ', e.kind.padEnd(8), e.text);
  }
  console.log('\nnews:');
  for (const n of d.news) console.log('  ', new Date(n.publishedAt).toISOString().slice(0, 16), n.source, '|', n.title, `[${n.topics}]`, n.imageUrl ? 'img' : '');
  console.log('\nsources:', d.sources.map((s) => `${s.label}: ${s.ok ? 'ok' : s.lastError}`).join(' | '));
  await service.stop();
  process.exit(d.opportunities.length && d.news.length ? 0 : 1);
}
void main();
