self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.pathname.endsWith('/synthesized')) {
    event.respondWith(new Response('intercepted'));
  } else if (url.searchParams.has('key')) {
    url.searchParams.set('value', 'intercepted');
    event.respondWith(fetch(url));
  }
});
