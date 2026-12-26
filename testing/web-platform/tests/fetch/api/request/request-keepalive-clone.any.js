// META: global=window,worker
// META: title=Quota of a cloned keepalive Request

function createRequest(keepalive) {
  return new Request('../resources/trickle.py?count=1&ms=0', {
    method: 'POST',
    keepalive,
    body: '*'.repeat(64 * 1024 + 1),
  });
}

promise_test(async t => {
  assert_equals((await fetch(createRequest(false).clone())).status, 200);
  await promise_rejects_js(t, TypeError, fetch(createRequest(true).clone()));
}, 'The body of a cloned Request counts toward the keepalive quota');
