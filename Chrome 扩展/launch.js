// openOptionsPage also brings an existing studio tab to the front.
try {
  const launcher = await chrome.tabs.getCurrent();
  await chrome.runtime.openOptionsPage();
  if (launcher?.id != null) await chrome.tabs.remove(launcher.id);
} catch {
  location.replace('studio.html');
}
