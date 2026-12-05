// Delay each automatic interaction, then recheck that its page and run are current.
function createPacedAction(context) {
  return async (element, action) => {
    const run = context(), url = location.href;
    if (!run) return false;
    await new Promise(resolve => setTimeout(resolve, 1000 + Math.floor(Math.random() * 1001)));
    if (context() !== run || location.href !== url || !chrome.runtime?.id || !element.isConnected ||
        !element.getClientRects().length || getComputedStyle(element).visibility === 'hidden' ||
        element.matches(':disabled, [aria-disabled=true]')) return false;
    await action();
    return true;
  };
}
