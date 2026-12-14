self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (action === 'stop-listening') {
        for (const client of windows) {
          client.postMessage({ type: 'HOOT_STOP_LISTENING' });
        }
        return undefined;
      }
      for (const client of windows) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
      return undefined;
    })(),
  );
});
