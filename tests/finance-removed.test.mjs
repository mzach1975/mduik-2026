// 2026-12-25: finance removed. Smoke-test the pages whose queries were edited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';

test('dashboards, student list/detail and every report still load after the finance removal', async () => {
  const t = await setup();
  const s = await t.call('adminA', 'POST', '/students', { fullName: 'Ali', ic: '150101-14-1234', classId: 'cls_a', placement: 'day' });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  for (const who of ['super', 'adminA']) {
    const d = await t.call(who, 'GET', '/dashboard');
    assert.equal(d.status, 200, `${who}: ${JSON.stringify(d.data)}`);
  }
  assert.equal((await t.call('adminA', 'GET', '/students')).status, 200);
  assert.equal((await t.call('adminA', 'GET', `/students/${s.data.id}`)).status, 200);
  assert.equal((await t.call('super', 'GET', '/schools')).status, 200);
  const list = await t.call('super', 'GET', '/reports');
  for (const id of list.data.reports) {
    const r = await t.call('super', 'GET', `/reports/${id}`);
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.data)}`);
  }
});
