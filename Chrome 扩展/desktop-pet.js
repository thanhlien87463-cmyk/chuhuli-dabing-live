const host = 'com.live_recorder.desktop_pet';
let port;
let nextAttempt = 0;
let previous;

export function publishToPet(status, reconnect = false) {
  if (!port && (reconnect || Date.now() >= nextAttempt)) {
    const connection = chrome.runtime.connectNative(host);
    connection.onDisconnect.addListener(() => {
      // The extension can keep recording even when the optional desktop app is absent.
      void chrome.runtime.lastError;
      if (port === connection) {
        port = undefined;
        nextAttempt = Date.now() + 15000;
      }
    });
    port = connection;
    previous = undefined;
  }
  if (!port) return;
  const update = JSON.stringify(status);
  if (update !== previous) {
    port.postMessage(status);
    previous = update;
  }
}
