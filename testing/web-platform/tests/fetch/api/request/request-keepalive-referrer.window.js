// META: title=Referrer of a keepalive fetch after history.pushState()

const url = new URL('../resources/inspect-headers.py?headers=referer', location);

async function getReferrer(init) {
  const response = await fetch(url, init);
  return response.headers.get('x-request-referer');
}

promise_test(async () => {
  history.pushState(null, '', 'pushed');
  assert_equals(await getReferrer({}), location.href, 'without keepalive');
  assert_equals(await getReferrer({keepalive: true}), location.href);
  assert_equals(
      await getReferrer({keepalive: true, referrerPolicy: 'origin'}),
      location.origin + '/');
}, 'The referrer of a keepalive fetch is the current URL of the document');
