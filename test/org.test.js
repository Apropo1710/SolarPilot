import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { last } from '../src/influx.js';

// Fake-InfluxDB: Abfrage ohne Organisation wird wie echt abgelehnt, Nachschlagen über den Bucket geht.
test('fehlende Organisation wird nachgeschlagen', async () => {
  const seen = [];
  const srv = http.createServer((q, res) => {
    const u = new URL(q.url, 'http://x'); seen.push(u.pathname + u.search);
    if (u.pathname === '/api/v2/buckets') return res.end(JSON.stringify({ buckets: [{ name: '_tasks', orgID: 'abc123' }, { name: 'meinbucket', orgID: 'abc123' }] }));
    if (u.pathname === '/api/v2/orgs/abc123') return res.end(JSON.stringify({ name: 'meineorg' }));
    if (u.pathname === '/api/v2/query') {
      if (!u.searchParams.get('org') && !u.searchParams.get('orgID')) { res.statusCode = 400; return res.end('{"code":"invalid","message":"failed to decode request body: Please provide either orgID or org"}'); }
      return res.end('#datatype\n,result,table,_time,_measurement,_field,_value\n,_result,0,2026-12-13T20:00:00Z,m,f,5\n');
    }
    res.statusCode = 404; res.end();
  });
  await new Promise(r => srv.listen(0, r));
  const cfg = { url: `http://127.0.0.1:${srv.address().port}`, org: '', bucket: '', token: 't' };
  const rows = await last(cfg, [{ m: 'm', f: 'f' }]);
  assert.equal(rows[0].v, 5); assert.equal(cfg.org, 'meineorg'); assert.equal(cfg.bucket, 'meinbucket');
  assert.ok(seen.some(x => x.includes('org=meineorg')));
  // Token ohne Leserecht für die Liste: klare Meldung
  const bad = http.createServer((q, res) => { res.statusCode = 401; res.end('{}'); });
  await new Promise(r => bad.listen(0, r));
  await assert.rejects(last({ url: `http://127.0.0.1:${bad.address().port}`, org: '', bucket: 'b', token: 't' }, [{ m: 'm', f: 'f' }]), /Organisation fehlt/);
  srv.close(); bad.close();
});
