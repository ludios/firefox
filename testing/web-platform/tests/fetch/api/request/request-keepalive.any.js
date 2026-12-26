// META: global=window,worker
// META: title=Request keepalive
// META: script=/common/utils.js
// META: script=/common/get-host-info.sub.js

test(() => {
  assert_false(new Request('/').keepalive, 'default');
  assert_true(new Request('/', {keepalive: true}).keepalive, 'true');
  assert_false(new Request('/', {keepalive: false}).keepalive, 'false');
  assert_true(new Request('/', {keepalive: 1}).keepalive, 'truish');
  assert_false(new Request('/', {keepalive: 0}).keepalive, 'falsy');
}, 'keepalive flag');

test(() => {
  const init = {method: 'POST', keepalive: true, body: new ReadableStream()};
  assert_throws_js(TypeError, () => {new Request('/', init)});
}, 'keepalive flag with stream body');

test(() => {
  const keepaliveRequest = new Request('/', {keepalive: true});
  const defaultRequest = new Request('/');
  assert_true(new Request(keepaliveRequest).keepalive, 'copied true');
  assert_false(new Request(defaultRequest).keepalive, 'copied false');
  assert_false(
      new Request(keepaliveRequest, {keepalive: false}).keepalive,
      'init overrides true');
  assert_true(
      new Request(defaultRequest, {keepalive: true}).keepalive,
      'init overrides false');
}, 'keepalive flag copied from a Request input');

test(() => {
  const input = new Request('/', {method: 'POST', keepalive: true});
  const init = {body: new ReadableStream(), duplex: 'half'};
  assert_throws_js(TypeError, () => {new Request(input, init)});
}, 'keepalive flag from a Request input with stream body');

promise_test(t => {
  // A keepalive request body is limited to 64 KiB, so fetch() must reject
  // this request only if it keeps the keepalive flag of its Request input.
  const body = '*'.repeat(65536 + 1);
  const request = new Request(
      '../resources/trickle.py?count=1&ms=0',
      {method: 'POST', keepalive: true, body});
  return promise_rejects_js(t, TypeError, fetch(request));
}, 'fetch() keeps the keepalive flag of a Request input');
