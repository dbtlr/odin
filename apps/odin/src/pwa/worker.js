self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode !== 'navigate' || request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== location.origin || url.pathname !== '/chat') {
    return;
  }
  event.respondWith(navigate(request));
});

async function navigate(request) {
  try {
    const response = await fetch(request);
    if (![502, 503, 504].includes(response.status)) {
      return response;
    }
  } catch {
    // No network. The installed worker includes the entire fallback.
  }
  return new Response(self.offlinePage, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
