self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  const alertId = event.notification?.data?.alertId ?? null;
  event.notification.close();

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

      if (action === 'got-it') {
        for (const client of windows) {
          client.postMessage({ type: 'HOOT_DISMISS_ALERT', alertId });
        }
        return undefined;
      }

      if (action === 'snooze-15') {
        for (const client of windows) {
          client.postMessage({ type: 'HOOT_SNOOZE', minutes: 15, alertId });
        }
        return undefined;
      }

      if (action === 'stop-listening') {
        for (const client of windows) {
          client.postMessage({ type: 'HOOT_STOP_LISTENING' });
        }
        return undefined;
      }

      for (const client of windows) {
        client.postMessage({ type: 'HOOT_FOCUS_ALERT', alertId });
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
