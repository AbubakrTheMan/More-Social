self.addEventListener('fetch', () => {});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(open => open[0] ? open[0].focus() : self.clients.openWindow('/')));
});
self.addEventListener('push', event => {
  const data = event.data?.json() ?? {};
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(open => self.registration.showNotification('MORE', {
    body: data.body, tag: data.tag, renotify: true, icon: '/icon-192.png',
    // MORE plays its own tone when it is on screen
    silent: data.silent || open.some(client => client.visibilityState === 'visible')
  })));
});
