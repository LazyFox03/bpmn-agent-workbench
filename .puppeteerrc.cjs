// Rendering only needs the headless shell. Skipping the full Chrome build halves the
// download that `npm install` triggers. To use a browser that is already installed
// instead, set BPMN_CHROME=/path/to/chrome (and PUPPETEER_SKIP_DOWNLOAD=1 for npm).
module.exports = {
  chrome: { skipDownload: true },
  'chrome-headless-shell': { skipDownload: false }
};
