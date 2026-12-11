// Headless rendering of BPMN XML to SVG / PNG using bpmn-js inside Chromium (puppeteer).
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

let browserPromise = null;

const PART_WIDTH = 1200;
const PART_OVERLAP = 150;

async function getBrowser() {
  if (!browserPromise) {
    const { default: puppeteer } = await import('puppeteer');
    const args = [ '--no-sandbox', '--disable-gpu', '--font-render-hinting=none' ];
    // BPMN_CHROME (or PUPPETEER_EXECUTABLE_PATH) points to a system Chrome / Chromium,
    // e.g. in the Docker image; otherwise the headless shell downloaded by puppeteer is used
    const executablePath = process.env.BPMN_CHROME || process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
    browserPromise = puppeteer.launch({
      headless: executablePath ? true : 'shell',
      args,
      executablePath
    });
  }
  return browserPromise;
}

/** Which browser binary renders, and where it comes from. */
export async function rendererInfo() {
  const browser = await getBrowser();
  const configured = process.env.BPMN_CHROME || process.env.PUPPETEER_EXECUTABLE_PATH;
  const child = browser.process();
  return {
    path: configured || (child && child.spawnfile) || 'unknown',
    source: configured ? 'installed browser set through BPMN_CHROME' : 'headless shell downloaded by npm ci'
  };
}

/** Width in pixels of a text as the rendering browser draws it in the label font. */
export async function measureInBrowser(text, fontSize) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    return await page.evaluate((value, size) => {
      const context = document.createElement('canvas').getContext('2d');
      context.font = `${size}px Arial, sans-serif`;
      return context.measureText(value).width;
    }, text, fontSize);
  } finally {
    await page.close();
  }
}

export async function closeRenderer() {
  if (browserPromise) {
    const browser = await browserPromise;
    browserPromise = null;
    await browser.close();
  }
}

/**
 * @param {string} xml BPMN 2.0 XML including BPMNDI
 * @param {{ scale?: number, padding?: number, png?: boolean, pdf?: boolean }} [options]
 * @returns {Promise<{ svg, png?, width, height, warnings, planes: Array }>} the root plane,
 *   plus `planes` with one entry per plane (root first, then collapsed sub-processes)
 */
export async function renderBpmn(xml, options = {}) {
  const { scale = 1.5, padding = 16, png = true } = options;
  const viewerScript = fs.readFileSync(
    require.resolve('bpmn-js/dist/bpmn-viewer.production.min.js'), 'utf8'
  );

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(
      '<!DOCTYPE html><html><body style="margin:0;background:#fff">' +
      '<div id="canvas" style="width:2000px;height:1200px"></div></body></html>'
    );
    await page.addScriptTag({ content: viewerScript });

    // one image per plane: the root diagram plus every collapsed sub-process
    const planes = await page.evaluate(async (diagramXML) => {
      const viewer = new window.BpmnJS({ container: '#canvas' });
      const { warnings } = await viewer.importXML(diagramXML);
      const canvas = viewer.get('canvas');
      const current = canvas.getRootElement();
      const roots = [ current, ...canvas.getRootElements().filter(root => root !== current) ];
      const results = [];
      for (const root of roots) {
        canvas.setRootElement(root);
        const { svg } = await viewer.saveSVG();
        const box = canvas.viewbox().inner;
        results.push({
          id: String(root.id).replace(/_plane$/, ''),
          svg,
          warnings: results.length ? [] : warnings.map(w => String(w.message || w)),
          width: Math.ceil(box.width),
          height: Math.ceil(box.height)
        });
      }
      return results;
    }, xml);

    if (!png) {
      return { ...planes[0], planes };
    }

    for (const plane of planes) {
      const width = Math.max(1, plane.width) + padding * 2;
      const height = Math.max(1, plane.height) + padding * 2;
      await page.setViewport({ width, height, deviceScaleFactor: scale });
      await page.setContent(
        '<!DOCTYPE html><html><body style="margin:0;background:#fff">' +
        `<div style="padding:${padding}px;width:${plane.width}px;height:${plane.height}px">` +
        plane.svg.replace(/^<\?xml[^>]*\?>\s*/, '').replace(/<!--[\s\S]*?-->\s*/, '') +
        '</div></body></html>'
      );
      const buffer = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
      plane.png = Buffer.from(buffer);
      if (options.pdf) {
        // one page exactly the size of the diagram, vector graphics
        plane.pdf = Buffer.from(await page.pdf({
          width: `${width}px`, height: `${height}px`, printBackground: true, pageRanges: '1'
        }));
      }

      // wide diagrams are unreadable once an image viewer scales them down:
      // also cut them into overlapping parts that keep labels legible
      plane.parts = [];
      if (width > PART_WIDTH * 1.25) {
        const step = PART_WIDTH - PART_OVERLAP;
        for (let x = 0; x < width - PART_OVERLAP; x += step) {
          const partWidth = Math.min(PART_WIDTH, width - x);
          const part = await page.screenshot({ type: 'png', clip: { x, y: 0, width: partWidth, height } });
          plane.parts.push(Buffer.from(part));
        }
      }
    }
    return { ...planes[0], planes };
  } finally {
    await page.close();
  }
}
