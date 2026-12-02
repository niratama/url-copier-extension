chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'offscreen-doc') {
    return false;
  }

  handleMessages(message, sendResponse);
  return true; // Keep channel open for async response
});

async function handleMessages(message, sendResponse) {
  try {
    if (message.type !== 'copy-data') {
      sendResponse({ success: false });
      return;
    }

    const text = message.data;
    const textArea = document.querySelector('#text');
    if (!textArea) {
      sendResponse({ success: false });
      return;
    }

    textArea.value = text;
    textArea.select();
    // Note: document.execCommand('copy') is deprecated but currently the
    // recommended approach for offscreen documents. navigator.clipboard API
    // has limitations in offscreen context. Consider migrating when
    // offscreen document support improves.
    const result = document.execCommand('copy');
    sendResponse({ success: result });
  } catch {
    sendResponse({ success: false });
  }
}
